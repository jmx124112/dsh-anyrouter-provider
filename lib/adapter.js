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
import { prepareRequestImages } from './media.js';

/** 该适配器拥有的 provider 路由。 */
export const PROVIDER = 'anyrelay';

/**
 * 逐帧解析 SSE，产出已 JSON 化的 data 负载。
 * @param stream - fetch 响应的 body 流。
 * @returns 事件对象流。
 */
export async function* parseSSE(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const cut = buffer.indexOf('\n\n');
        if (cut === -1) break;
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const payload = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n');
        if (payload.length === 0 || payload === '[DONE]') continue;
        try {
          yield JSON.parse(payload);
        } catch {
          // 中转偶尔插入非 JSON 心跳帧，跳过即可。
        }
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 已被上层取消时 release 会抛，忽略。
    }
  }
}

/**
 * 一句话说清这个状态码在中转语境下意味着什么。
 *
 * 这个中转对三种完全不同的情况都回同一句 `Service Unavailable`（渠道挂了、
 * 账号没开分组、被限流），不把差别写出来，界面上就只剩猜。
 * @param status - HTTP 状态码。
 * @returns 可操作的解释；无话可说时返回空串。
 */
function hintForStatus(status) {
  if (status === 400) return '上游随机拒绝（实测约 25%，同内容重发常能过）；若持续失败再考虑请求体过大';
  if (status === 401 || status === 403) return 'API key 无效或该 key 没有这个模型的权限';
  if (status === 404) return '该端点或模型在这个中转上不存在';
  if (status === 429) return '限流或配额耗尽：等窗口过去，或换一个模型';
  if (status === 502 || status === 503 || status === 504) return '该模型当前没有可用渠道：上游停服，或这个 key 的分组未开通该模型';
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
  const retryAfter = Number(response.headers.get('retry-after'));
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
      JSON.stringify({ status, at: new Date().toISOString(), message: message ?? '', body }, null, 1),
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
    const { models, defaultContextWindow, maxOutputTokens } = this.dependencies.options();
    const entry = models.find((candidate) => candidate.id === model);
    return {
      provider,
      id: model,
      name: entry?.name ?? model,
      inputModalities: modalitiesOf(entry),
      context: { contextWindow: entry?.contextWindow ?? defaultContextWindow },
      ...(typeof maxOutputTokens === 'number' && maxOutputTokens > 0
        ? { defaultMaxTokens: maxOutputTokens }
        : {}),
    };
  }

  /**
   * 发起一次流式请求。
   *
   * 一条 provider 路由下可以并存两种线协议：`/v1/responses`（gpt-6.x 那条）
   * 和 `/v1/messages`（claude 那条）。这个中转的模型分属两边，任何一边都
   * 覆盖不全，所以按模型配置里的 `protocol` 分流。
   * @param options - 已装配好的请求。
   * @returns chunk 流。
   */
  async *stream(options) {
    const settings = this.dependencies.options();
    const entry = settings.models.find((candidate) => candidate.id === options.model);
    const protocol = entry?.protocol === 'anthropic' ? 'anthropic' : 'responses';

    // 图片字节要异步取，wire 是同步拼装的，所以先一次性读完再进协议层。
    const images = await prepareRequestImages(this.dependencies.attachments?.(), options.messages, options.signal);
    const withImages = { ...options, images };

    if (protocol === 'anthropic') {
      const body = buildAnthropicBody(withImages, settings.anthropicMaxTokens);
      yield* this.runStream(translateAnthropic, '/messages', body, settings, options);
      return;
    }

    const body = buildBody({
      model: options.model,
      messages: options.messages,
      system: options.system,
      tools: options.tools,
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      reasoningEffort: options.reasoningEffort,
      sessionId: options.sessionId,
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
   * 发请求并把响应体交回去，两种协议共用。
   * @param path - `/responses` 或 `/messages`。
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
    const url = `${settings.baseURL.replace(/\/+$/, '')}${path}`;
    const timeout = AbortSignal.timeout ? AbortSignal.timeout(settings.requestTimeoutMs) : undefined;
    const signal =
      options.signal && timeout ? AbortSignal.any([options.signal, timeout]) : (options.signal ?? timeout);

    // 两种 header 都带：中转对 anthropic 路径认 x-api-key，对 responses 认 Bearer。
    const headers = {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      authorization: `Bearer ${apiKey}`,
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
        `[${PROVIDER}] transport failure: ${cause?.message ?? cause}`,
        aborted ? 'ABORTED' : 'TRANSPORT',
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
