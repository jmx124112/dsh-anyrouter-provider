/** AnyRouter configuration facade; all inference and replay belong to dsh's PiAiAdapter. */
import { LlmAdapter, LlmError, assertUsableApiKey, createUserMessage, resolveRetryPolicy } from '@deepseek-ai/dsh-llm';
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai';
import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { googleProvider } from '@earendil-works/pi-ai/providers/google';
import { MODEL_THINKING_LEVELS } from '@earendil-works/pi-ai/providers/model-schema';
import { clampOpenAIPromptCacheKey } from '@earendil-works/pi-ai/api/openai-prompt-cache';
import { codexRequestOptions, reasoningMetadata } from './codex.js';

export const PROVIDER = 'anyrelay';

const builtins = {
  responses: { api: 'openai-responses', provider: openaiProvider() },
  anthropic: { api: 'anthropic-messages', provider: anthropicProvider() },
  gemini: { api: 'google-generative-ai', provider: googleProvider() },
};

/** SDKs append different paths: OpenAI /responses, Anthropic /v1/messages, Google /models. */
export function protocolBaseURL(baseURL, protocol) {
  const url = new URL(baseURL);
  url.search = '';
  url.hash = '';
  let path = url.pathname.replace(/\/+$/, '');
  if (protocol === 'anthropic') path = path.replace(/\/v1$/, '');
  if (protocol === 'gemini') path = path.replace(/\/(?:v1|v1beta)$/, '') + '/v1beta';
  url.pathname = path;
  return url.href.replace(/\/+$/, '');
}

/** A streamed answer that has not even started headers by now is not coming. */
export const HEADERS_TIMEOUT_MS = 90_000;

/**
 * AnyRouter finishes an SSE answer and then leaves the connection open, so a client that waits
 * for EOF hangs until its own timeout even though every frame arrived. End the stream as soon as
 * the protocol's terminal frame is read; the relay sends nothing after it. Also bound the wait for
 * response headers, which a streamed answer returns in seconds: a silent route then fails as a
 * resumable timeout instead of holding the turn for minutes.
 * @param inner - fetch override the SDK instance supplied, if any.
 * @param terminals - literal frames that mean the response is complete.
 * @returns a fetch that closes the body at the terminal frame.
 */
export function terminalEventFetch(inner, terminals) {
  const base = inner ?? globalThis.fetch;
  const encoder = new TextEncoder();
  return async function anyRouterTerminalFetch(input, init) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new LlmError('AnyRouter sent no response headers in time', 'TIMEOUT'));
    }, HEADERS_TIMEOUT_MS);
    let response;
    try {
      const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
      response = await base(input, { ...init, signal });
    } catch (error) {
      if (controller.signal.aborted && controller.signal.reason instanceof LlmError) throw controller.signal.reason;
      throw error;
    } finally {
      clearTimeout(timer);
    }
    const streaming = (response.headers.get('content-type') ?? '').includes('text/event-stream');
    if (!response.ok || !streaming || response.body === null) return response;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const body = new ReadableStream({
      start(controller) {
        (async () => {
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) {
                if (buffer.length > 0) controller.enqueue(encoder.encode(buffer));
                controller.close();
                return;
              }
              buffer += decoder.decode(value, { stream: true });
              let boundary;
              while ((boundary = buffer.indexOf('\n\n')) !== -1) {
                const frame = buffer.slice(0, boundary + 2);
                buffer = buffer.slice(boundary + 2);
                controller.enqueue(encoder.encode(frame));
                if (terminals.some((terminal) => frame.includes(terminal))) {
                  controller.close();
                  await reader.cancel().catch(() => {});
                  return;
                }
              }
            }
          } catch (error) {
            controller.error(error);
          }
        })();
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: new Headers(response.headers) });
  };
}

/** Codes where the request itself is sound and only the route failed. */
export const RESUMABLE_CODES = ['SERVER', 'RATE_LIMIT', 'TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'EMPTY_RESPONSE'];

/**
 * dsh retries the frozen prepared call, so a route that dies keeps failing on every attempt while
 * a fresh message would succeed. Resume the way a human does: open a new dispatch with one added
 * follow-up turn. Only reachable before any content ships, because resuming after visible output
 * would duplicate it.
 * @param adapter - the live adapter, re-snapshotted per attempt.
 * @param options - the caller's request.
 * @param settings - optional `{ attempts, delayMs, text }` overrides.
 * @returns the chunk stream, possibly after one or more resumes.
 */
export async function* autoResume(dispatch, options, { attempts = 2, delayMs = 2000, text = '继续' } = {}) {
  let messages = options.messages;
  for (let attempt = 0; ; attempt += 1) {
    let produced = 0;
    let terminal = null;
    let failure = null;
    try {
      for await (const chunk of dispatch({ ...options, messages }, attempt)) {
        // The seam reports a dispatch failure as a terminal `finish` chunk, not a throw, so the
        // decision to resume has to read that chunk instead of waiting for an exception.
        if (chunk?.type === 'finish') {
          terminal = chunk;
          if (chunk.reason?.kind === 'error') {
            failure = chunk.reason.failure;
            break;
          }
          yield chunk;
          continue;
        }
        produced += 1;
        yield chunk;
      }
    } catch (error) {
      failure = error;
      terminal = null;
    }
    if (failure === null) return;
    const code = failure?.code;
    const message = failure?.message ?? '';
    const resumable = RESUMABLE_CODES.includes(code);
    // A vanished channel needs a long wait, not a fast replay: leave it to the host's backoff
    // instead of stacking immediate redials that churn the same dead route.
    const channelGap = /get_channel_failed|可用渠道不存在|no available channel/i.test(message);
    if (produced > 0 || !resumable || channelGap || attempt >= attempts) {
      if (terminal !== null) {
        yield terminal;
        return;
      }
      throw failure;
    }
    if (delayMs > 0) await new Promise((resolve) => { setTimeout(resolve, delayMs); });
    messages = [...messages, createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'human' } })];
  }
}

/** Terminal frames per protocol; the relay emits nothing after them. */
const terminalsOf = {
  'openai-responses': ['"type":"response.completed"', '"type":"response.failed"', '"type":"response.incomplete"'],
  'anthropic-messages': ['"type":"message_stop"'],
};

/**
 * Relay-side rejections name the real cause inside a generic upstream failure, and the shared
 * classifier reports some of them as an invalid credential. Two kinds exist here: a request shape
 * the relay will reject identically every time, and a channel that is momentarily absent and comes
 * back on a later attempt. Only the first justifies giving up.
 */
const permanentDefects = [
  /thought_signature/i,
  /function call is missing/i,
  /was not found or your project does not have access to it/i,
];
const recoverableGaps = [
  /get_channel_failed/i,
  /requested model .* was not found/i,
  /no available channel/i,
  /可用渠道不存在/,
];

export async function* clarifyRelayErrors(inner) {
  try {
    yield* inner;
  } catch (error) {
    const message = typeof error?.message === 'string' ? error.message : '';
    if (permanentDefects.some((pattern) => pattern.test(message))) {
      throw new LlmError(`AnyRouter rejected this request: ${message}`, 'PROVIDER', { cause: error });
    }
    if (recoverableGaps.some((pattern) => pattern.test(message))) {
      // Channels flap; the retry policy is exactly the tool for this.
      throw new LlmError(`AnyRouter has no live channel for this model: ${message}`, 'SERVER', { cause: error });
    }
    throw error;
  }
}

/**
 * AnyRouter's Gemini channel rejects the doubled `/v1beta/v1/models` path the SDK builds and
 * stalls on `streamGenerateContent`, while `generateContent` answers reliably. Normalize the
 * version segment and return the finished body as a single SSE frame, so the SDK's own stream
 * parsing, tool calls, thinking parts and signatures stay in charge.
 * @param inner - fetch override the SDK instance supplied, if any.
 * @returns a fetch that only rewrites Gemini generate-content stream requests.
 */
export function geminiNonStreamFetch(inner) {
  const base = inner ?? globalThis.fetch;
  return async function anyRouterGeminiFetch(input, init) {
    const url = typeof input === 'string' ? input : input?.url;
    if (typeof url !== 'string' || !url.includes(':streamGenerateContent')) return base(input, init);
    const target = new URL(url);
    target.pathname = target.pathname
      .replace(/\/v1beta\/v1\/models\//, '/v1beta/models/')
      .replace(/\/v1\/models\//, '/v1beta/models/')
      .replace(':streamGenerateContent', ':generateContent');
    target.searchParams.delete('alt');
    const response = await base(target.href, init);
    if (!response.ok) return response;
    const payload = (await response.text()).trim();
    if (payload.length === 0) {
      return new Response('AnyRouter: empty Gemini response body', { status: 502, statusText: 'Bad Gateway' });
    }
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${payload}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
}

/** Only relay-required payload changes; never interpret an event or serialize dsh history. */
export function anyRouterPayload(payload, model, sessionId) {
  if (model.api !== 'openai-responses') return payload;
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.input)) {
    throw new LlmError('AnyRouter Responses requires the built-in SDK input array', 'INVALID_REQUEST');
  }
  const result = {
    ...payload,
    store: true,
    stream: true,
    prompt_cache_key: clampOpenAIPromptCacheKey(String(sessionId ?? payload.prompt_cache_key ?? `anyrelay:${model.id}`)),
  };
  // The relay rejects encrypted replay and reasoning summaries; normal history remains SDK-owned.
  delete result.include;
  if (result.reasoning) {
    const { summary: _summary, ...reasoning } = result.reasoning;
    result.reasoning = reasoning;
  }
  return result;
}

function protocolOf(entry) {
  const protocol = entry.protocol ?? 'responses';
  if (!Object.hasOwn(builtins, protocol)) {
    throw new LlmError(`Unsupported AnyRouter protocol: ${protocol}`, 'INVALID_REQUEST');
  }
  return protocol;
}

function modelOf(entry, settings) {
  const protocol = protocolOf(entry);
  const { api, provider } = builtins[protocol];
  const catalog = provider.getModels().find(model => model.id === entry.id);
  const metadata = reasoningMetadata(entry.id, protocol);
  const offered = metadata?.efforts.filter(effort => MODEL_THINKING_LEVELS.includes(effort.id));
  const thinkingLevelMap = offered ? Object.fromEntries(MODEL_THINKING_LEVELS.map(level => [
    level, offered.some(effort => effort.id === level) ? level : null,
  ])) : catalog?.thinkingLevelMap;
  return {
    ...catalog,
    id: entry.id,
    name: entry.name ?? entry.id,
    api,
    provider: PROVIDER,
    baseUrl: protocolBaseURL(settings.baseURL, protocol),
    input: entry.vision === true ? ['text', 'image'] : ['text'],
    contextWindow: entry.contextWindow ?? settings.defaultContextWindow ?? 200000,
    maxTokens: settings.maxOutputTokens > 0 ? settings.maxOutputTokens : (catalog?.maxTokens ?? 128000),
    // A gateway has no published price. Do not inherit a vendor's pricing as the relay's price.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    reasoning: offered ? offered.length > 0 : (catalog?.reasoning ?? false),
    ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
  };
}

/** The public ResolvedPiAiProviderProfile contract, not a copy of the built-in wire implementation. */
function profileOf(settings, providerName) {
  const models = settings.models.map(entry => modelOf(entry, settings));
  const provider = {
    id: PROVIDER,
    name: providerName,
    auth: { apiKey: {
      name: 'AnyRouter credential',
      resolve: async ({ credential }) => ({ auth: { apiKey: credential?.key }, source: 'dsh credentials' }),
    } },
    getModels: () => models,
  };
  for (const method of ['stream', 'streamSimple']) {
    provider[method] = (model, context, options) => {
      const native = Object.values(builtins).find(route => route.api === model.api)?.provider;
      if (!native) throw new LlmError(`Unsupported AnyRouter API: ${model.api}`, 'INVALID_REQUEST');
      const onPayload = options?.onPayload;
      const terminals = terminalsOf[model.api];
      return native[method](model, context, {
        ...options,
        fetch: model.api === 'google-generative-ai'
          // Gemini is fetched without streaming; every other protocol keeps the SDK transport.
          ? geminiNonStreamFetch(options?.fetch)
          : terminals ? terminalEventFetch(options?.fetch, terminals) : options?.fetch,
        async onPayload(payload, currentModel) {
          const next = await onPayload?.(payload, currentModel);
          return anyRouterPayload(next === undefined ? payload : next, currentModel, options?.sessionId);
        },
      });
    };
  }
  const configuredMaxTokens = new Map(models.flatMap(model => {
    const cap = settings.maxOutputTokens > 0 ? settings.maxOutputTokens
      : model.api === 'anthropic-messages' ? (settings.anthropicMaxTokens ?? 8192) : undefined;
    return cap === undefined ? [] : [[model.id, cap]];
  }));
  return {
    provider: PROVIDER,
    displayName: providerName,
    piProvider: provider,
    apiKeyEnv: settings.apiKeyEnv,
    timeoutMs: settings.requestTimeoutMs ?? 120000,
    streamIdleTimeoutMs: settings.requestTimeoutMs ?? 120000,
    maxRequestImageBytes: 20 * 1024 * 1024,
    maxRequestImages: 50,
    imageOffloadCountQuantum: 10,
    requestImagePixelBudget: 1568 * 1568,
    requestImageMaxBytes: 1024 * 1024,
    configuredMaxTokens,
    modelErrors: new Map(),
    retryPolicy: resolveRetryPolicy(settings.retry, 'llm-anyrouter.retry'),
  };
}

export class AnyRouterAdapter extends LlmAdapter {
  constructor(dependencies) {
    super();
    this.dependencies = dependencies;
    // This route uses only dsh's explicit API-key override. No OAuth login, ambient key, or disk store.
    this.auth = {
      credentials: new InMemoryCredentialStore(),
      authContext: { env: async () => undefined, fileExists: async () => false },
    };
  }

  snapshot() {
    const settings = structuredClone(this.dependencies.options());
    const providerName = this.dependencies.providerName ?? 'AnyRouter';
    const profile = profileOf(settings, providerName);
    const profiles = new Map([[PROVIDER, profile]]);
    const delegate = new PiAiAdapter({
      profiles: () => profiles,
      resolveApiKey: async () => assertUsableApiKey(
        await this.dependencies.resolveApiKey(settings), 'llm-anyrouter', settings.apiKeyEnv,
      ),
      auth: this.auth,
      resolveAttachments: this.dependencies.attachments,
      resolveImageAccess: this.dependencies.resolveImageAccess,
      onReplayDegrade: this.dependencies.onReplayDegrade,
      onThinkingOmitted: this.dependencies.onThinkingOmitted,
    });
    return { settings, delegate, profile };
  }

  providerInfo(provider) {
    return { id: provider, name: this.dependencies.providerName ?? 'AnyRouter' };
  }

  providerRetryPolicy() {
    return resolveRetryPolicy(this.dependencies.options().retry, 'llm-anyrouter.retry');
  }

  async listModels(provider) {
    const { settings, delegate } = this.snapshot();
    const allow = settings.visibleModels?.length ? new Set(settings.visibleModels) : undefined;
    const listed = await delegate.listModels(provider);
    return listed.filter(entry => allow === undefined || allow.has(entry.id)).map(entry => {
      const description = settings.models.find(model => model.id === entry.id)?.description;
      return { ...entry, ...(description ? { description } : {}) };
    });
  }

  async resolveModel(provider, model, signal) {
    const snapshot = this.snapshot();
    return this.modelInfo(await snapshot.delegate.resolveModel(provider, model, signal), snapshot.settings);
  }

  modelInfo(info, settings) {
    const entry = settings.models.find(model => model.id === info.id);
    const metadata = reasoningMetadata(info.id, entry?.protocol, settings.defaultReasoningEffort);
    const defaultEffort = metadata?.defaultEffort;
    if (!info.reasoning?.efforts.some(effort => effort.id === defaultEffort)) return info;
    return { ...info, reasoning: { ...info.reasoning, defaultEffort } };
  }

  imageRequestTarget(provider, model, image) {
    return this.snapshot().delegate.imageRequestTarget(provider, model, image);
  }

  async prepareCall(provider, model, signal) {
    const snapshot = this.snapshot();
    const prepared = await snapshot.delegate.prepareCall(provider, model, signal);
    return {
      model: this.modelInfo(prepared.model, snapshot.settings),
      // The first attempt honours this step's frozen snapshot. A resume is a new turn, so it may
      // read configuration afresh — exactly what sending a follow-up message would do.
      stream: (options) => clarifyRelayErrors(autoResume((request, attempt) => {
        if (attempt === 0) return prepared.stream(this.requestOptions(request, snapshot));
        const fresh = this.snapshot();
        return fresh.delegate.stream(this.requestOptions(request, fresh));
      }, options)),
    };
  }

  requestOptions(options, { settings, profile }) {
    const entry = settings.models.find(model => model.id === options.model);
    const metadata = reasoningMetadata(options.model, entry?.protocol, settings.defaultReasoningEffort);
    // Preserve an explicit effort. Unsupported selections fail at the built-in seam instead of clamping.
    const defaultEffort = MODEL_THINKING_LEVELS.includes(metadata?.defaultEffort) ? metadata.defaultEffort : undefined;
    const maxTokens = options.maxTokens ?? profile.configuredMaxTokens.get(options.model);
    return codexRequestOptions({
      ...options,
      ...(options.reasoningEffort === undefined && defaultEffort ? { reasoningEffort: defaultEffort } : {}),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    }, settings.codexMode);
  }

  stream(options) {
    return clarifyRelayErrors(autoResume((request) => {
      const snapshot = this.snapshot();
      return snapshot.delegate.stream(this.requestOptions(request, snapshot));
    }, options));
  }
}
