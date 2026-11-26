/**
 * AnyRouter（只提供 /v1/responses 的中转）的自持 provider 适配器。
 *
 * 与 dsh 自带的 pi-ai 适配器的区别：请求体由本文件自己组装，因此
 * `store`、`reasoning.summary`、`include` 这些中转挑剔的字段不必再
 * 靠改第三方 dist 来迁就。重试策略也在 `providerRetryPolicy()` 里
 * 直接给出，不依赖 provider 配置。
 */

import { LlmAdapter, LlmError, assertUsableApiKey, resolveRetryPolicy } from '@deepseek-ai/dsh-llm';
import { buildBody } from './wire.js';
import { translateResponses } from './translate.js';
import { buildAnthropicBody } from './anthropic-wire.js';
import { translateAnthropic } from './anthropic-translate.js';
import { buildGeminiBody, geminiEndpoint } from './gemini-wire.js';
import { translateGemini } from './gemini-translate.js';
import { prepareRequestImages } from './media.js';
import { codexRequestOptions, reasoningMetadata } from './codex.js';

/** 该适配器拥有的 provider 路由。 */
export const PROVIDER = 'anyrelay';

import { parseSSE } from './sse.js';
export { parseSSE } from './sse.js';

/**
 * 一句话说清这个状态码在中转语境下意味着什么。
 *
 * 这个中转对三种完全不同的情况都回同一句 `Service Unavailable`（渠道挂了、
 * 账号没开分组、被限流），不把差别写出来，界面上就只剩猜。
 * @param status - HTTP 状态码。
 * @returns 可操作的解释；无话可说时返回空串。
 */
function hintForStatus(status) {
  if (status === 400) return '请求被上游拒绝；请根据响应正文检查字段、模型及上下文限制';
  if (status === 401 || status === 403) return 'API key 无效或该 key 没有这个模型的权限';
  if (status === 404) return '该端点或模型在这个中转上不存在';
  if (status === 429) return '限流或配额耗尽：等窗口过去，或换一个模型';
  if (status === 502 || status === 503 || status === 504) return '上游服务暂时失败；具体原因以响应正文为准';
  return '';
}

/** HTTP 状态 → dsh 的失败码。 */
function codeForStatus(status) {
  if (status === 401 || status === 403) return 'AUTH';
  if (status === 404) return 'NOT_FOUND';
  if (status === 408) return 'TIMEOUT';
  if (status === 429) return 'RATE_LIMIT';
  if (status >= 500) return 'SERVER';
  if (status >= 400) return 'INVALID_REQUEST';
  return 'PROVIDER';
}

/**
 * 把一次失败响应变成 LlmError，尽量保留中转自己给的说明。
 * @param response - fetch 响应。
 * @param provider - 路由名，用于消息前缀。
 * @returns 待抛出的错误。
 */
async function errorFromResponse(response, provider) {
  let detail = '';
  try {
    const raw = await response.text();
    try {
      const parsed = JSON.parse(raw);
      detail = String(
        parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? raw,
      );
    } catch {
      detail = raw;
    }
  } catch {
    // 读不出正文就只用状态码。
  }
  const hint = hintForStatus(response.status);
  const head = `[${provider}] ${response.status} ${detail || response.statusText}`.trim();
  const message = hint.length > 0 ? `${head} —— ${hint}` : head;
  const rawRetryAfter = response.headers.get('retry-after');
  const seconds = rawRetryAfter && /^\d+(?:\.\d+)?$/.test(rawRetryAfter) ? Number(rawRetryAfter) : NaN;
  const retryAfter = Number.isFinite(seconds) ? seconds : (Date.parse(rawRetryAfter ?? '') - Date.now()) / 1000;
  return new LlmError(message, codeForStatus(response.status), {
    status: response.status,
    ...(Number.isFinite(retryAfter) && retryAfter > 0
      ? { providerRetryAfterMs: retryAfter * 1000 }
      : {}),
  });
}

/**
 * 失败时落一份请求快照，便于对照上游的拒绝理由。
 *
 * 只保留最后一次：这些请求体动辄几百 KB，攒多了没意义。写盘失败一律吞掉，
 * 诊断设施不能反过来把请求搞挂。
 * @param body - 刚发出去的请求体。
 * @param status - 上游返回的状态码。
 */
async function dumpFailedRequest(body, status, message) {
  try {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { homedir } = await import('node:os');
    const path = `${homedir()}/.local/state/dsh-anyrouter`;
    await mkdir(path, { recursive: true });
    await writeFile(
      `${path}/last-failed-request.json`,
      JSON.stringify({ status, at: new Date().toISOString(), message: message ?? '', model: body.model, inputItems: body.input?.length ?? body.messages?.length, requestBytes: Buffer.byteLength(JSON.stringify(body)) }, null, 1),
      { mode: 0o600 },
    );
  } catch {
    // 诊断输出不允许影响请求结果。
  }
}

/** 一个模型声明的输入模态；没说支持图片就只报文本。 */
function modalitiesOf(entry) {
  return entry?.vision === true ? ['text', 'image'] : ['text'];
}

/** 一个 provider 路由的适配器。 */
export class AnyRouterAdapter extends LlmAdapter {
  /**
   * @param dependencies - 读取当前配置与凭据的两个回调。
   */
  constructor(dependencies) {
    super();
    this.dependencies = dependencies;
  }

  /** @returns 路由的展示信息。 */
  providerInfo(provider) {
    return { id: provider, name: this.dependencies.providerName ?? 'AnyRouter' };
  }

  /**
   * 路由级重试策略。这是插件里唯一决定「重试几次」的地方。
   * @returns 解析后的策略。
   */
  providerRetryPolicy(_provider) {
    return resolveRetryPolicy(this.dependencies.options().retry, `llm-anyrouter.retry`);
  }

  /** @returns 配置里声明的模型目录。 */
  async listModels(provider) {
    const { models, visibleModels } = this.dependencies.options();
    const allow = Array.isArray(visibleModels) && visibleModels.length > 0 ? new Set(visibleModels) : undefined;
    return models
      .filter((entry) => allow === undefined || allow.has(entry.id))
      .map((entry) => ({
      provider,
      id: entry.id,
      name: entry.name ?? entry.id,
        inputModalities: modalitiesOf(entry),
        ...(entry.description ? { description: entry.description } : {}),
      }));
  }

  /**
   * 解析单个模型的元信息。
   * @param provider - 路由名。
   * @param model - 模型 id。
   * @returns 含上下文容量的解析结果。
   */
  async resolveModel(provider, model) {
    const { models, defaultContextWindow, maxOutputTokens, defaultReasoningEffort } = this.dependencies.options();
    const entry = models.find((candidate) => candidate.id === model);
    const reasoning = reasoningMetadata(model, entry?.protocol, defaultReasoningEffort);
    return {
      provider,
      id: model,
      name: entry?.name ?? model,
      inputModalities: modalitiesOf(entry),
      context: { contextWindow: entry?.contextWindow ?? defaultContextWindow },
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(typeof maxOutputTokens === 'number' && maxOutputTokens > 0
        ? { defaultMaxTokens: maxOutputTokens }
        : {}),
    };
  }

  /**
   * 发起一次流式请求。
   *
   * 模型配置里的 protocol 决定独立的 Responses、Anthropic 或 Gemini
   * 请求体、端点、认证和 SSE 转换；未知协议显式报错。
   * @param options - 已装配好的请求。
   * @returns chunk 流。
   */
  async *stream(options) {
    const settings = this.dependencies.options();
    const entry = settings.models.find((candidate) => candidate.id === options.model);
    const protocol = entry?.protocol ?? 'responses';
    if (!['responses', 'anthropic', 'gemini'].includes(protocol)) {
      throw new LlmError(`Unsupported AnyRouter protocol: ${protocol}`, 'INVALID_REQUEST');
    }

    // 图片字节要异步取，wire 是同步拼装的，所以先一次性读完再进协议层。
    const images = await prepareRequestImages(this.dependencies.attachments?.(), options.messages, options.signal);
    const request = codexRequestOptions(options, settings.codexMode);
    const withImages = { ...request, images };

    if (protocol === 'anthropic') {
      const body = buildAnthropicBody(withImages, settings.anthropicMaxTokens);
      yield* this.runStream(translateAnthropic, '/messages', body, settings, options);
      return;
    }

    if (protocol === 'gemini') {
      const body = buildGeminiBody(withImages);
      yield* this.runStream(translateGemini, geminiEndpoint(settings.baseURL, request.model), body, settings, options);
      return;
    }

    const body = buildBody({
      model: request.model,
      messages: request.messages,
      system: request.system,
      tools: request.tools,
      maxTokens: request.maxTokens,
      temperature: request.temperature,
      reasoningEffort: request.reasoningEffort,
      sessionId: request.sessionId,
      images,
    });
    yield* this.runStream(translateResponses, '/responses', body, settings, options);
  }

  /**
   * 跑一次转换并保证失败时留下请求快照。
   *
   * HTTP 非 2xx 时 `openStream` 自己会落盘；流内错误（`response.failed`、
   * 流被截断）原来只在日志里留一行消息，没有请求上下文，事后对不上。
   * @param translator - 该协议的 chunk 翻译器。
   * @param path - 端点路径。
   * @param body - 请求体。
   * @param settings - 当前插件配置。
   * @param options - GenerateOptions 的子集。
   * @returns chunk 流。
   */
  async *runStream(translator, path, body, settings, options) {
    try {
      const stream = await this.openStream(path, body, settings, options);
      yield* translator(stream);
    } catch (error) {
      if (error?.code === 'ABORTED' || options.signal?.aborted === true) throw error;
      // 非 LlmError 基本都来自读 SSE 流时的网络中断（undici 抛 TypeError: terminated /
      // SocketError: other side closed）。这类错误没有 code，原样抛出会被当成不可重试，
      // 一次断流就把整轮对话打挂；包成 TRANSPORT 才能走重试。
      const failure =
        error instanceof LlmError
          ? error
          : new LlmError(`[${PROVIDER}] stream interrupted: ${error?.message ?? error}`, 'TRANSPORT', { cause: error });
      await dumpFailedRequest(body, `stream:${failure.code ?? 'unknown'}`, String(failure.message ?? ''));
      throw failure;
    }
  }

  /**
   * 发请求并把响应体交回去，三个协议共用传输和错误处理。
   * @param path - `/responses`、`/messages` 或 Gemini 的完整端点。
   * @param body - 已组装好的请求体。
   * @param settings - 当前插件配置。
   * @param options - GenerateOptions 的子集（用它的 signal）。
   * @returns 响应体流。
   */
  async openStream(path, body, settings, options) {
    const apiKey = assertUsableApiKey(
      await this.dependencies.resolveApiKey(),
      'llm-anyrouter',
      settings.apiKeyEnv,
    );
    const gemini = /^https?:\/\//.test(path);
    const url = gemini ? path : `${settings.baseURL.replace(/\/+$/, '')}${path}`;
    const timeout = AbortSignal.timeout ? AbortSignal.timeout(settings.requestTimeoutMs) : undefined;
    const signal =
      options.signal && timeout ? AbortSignal.any([options.signal, timeout]) : (options.signal ?? timeout);

    const headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      ...(gemini ? { 'x-goog-api-key': apiKey } : { authorization: `Bearer ${apiKey}` }),
    };
    if (path === '/messages') {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    }

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      });
    } catch (cause) {
      const aborted = options.signal?.aborted === true;
      throw new LlmError(
        `[${PROVIDER}] transport failure: ${cause?.message ?? cause}${cause?.cause?.code ? ` (${cause.cause.code})` : ''}`,
        aborted ? 'ABORTED' : timeout?.aborted ? 'TIMEOUT' : 'TRANSPORT',
        { cause },
      );
    }

    if (!response.ok) {
      // 失败时留一份请求快照：中转只回 "bad response status code 400"，
      // 不给上游细节，事后能对照的就是我们自己发出去的东西。
      const failure = await errorFromResponse(response, PROVIDER);
      await dumpFailedRequest(body, response.status, failure.message);
      throw failure;
    }
    if (response.body === null) {
      throw new LlmError(`[${PROVIDER}] empty response body`, 'EMPTY_RESPONSE');
    }
    return parseSSE(response.body);
  }
}
