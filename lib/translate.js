/**
 * Responses API 的 SSE 事件 → dsh 的 StreamChunk。
 *
 * 契约（dsh-llm 的 StreamChunk）：先 block-start，再若干 delta，再 block-end；
 * 最后恰好一条 usage 和一条 finish。index 是本适配器自己的连续序号，
 * 与中转那边的 output_index 无关。
 */

import { LlmError } from '@deepseek-ai/dsh-llm';

/** 终止帧里出现的 status 值 → 是否需要补 block-end。 */
const TERMINAL_EVENTS = new Set(['response.completed', 'response.incomplete', 'response.done']);

/**
 * 流内错误 → dsh 的失败码。
 *
 * 这一类错误藏在 HTTP 200 的 SSE 里（`error` / `response.failed` 帧），
 * 中转把上游的配额、限流、容量问题都从这条路吐出来。归类不准的代价很实际：
 * 归成不可重试，一次区域配额抖动就直接把整轮打挂。
 * @param text - 上游给的错误文本。
 * @returns dsh 的稳定失败码。
 */
export function codeForStreamMessage(text) {
  const message = String(text ?? '');
  // Permanent failures precede incidental capacity words.
  if (/authentication|authorization|unauthorized|forbidden|invalid[ _-]*(?:api[ _-]*)?key|api[ _-]*key.*(?:invalid|expired)|\b40[13]\b|认证|鉴权|未授权|权限不足|密钥.*(?:无效|过期)/i.test(message)) return 'AUTH';
  if (/context|maximum.*length|too long|token.*limit|上下文|长度|过长/i.test(message)) return 'INVALID_REQUEST';
  if (/invalid|unsupported|bad[ _-]*request|\b400\b|无效|不支持|参数错误/i.test(message)) return 'INVALID_REQUEST';
  if (/rate[ _-]?limit|too many requests|\b429\b|限流|频率|请求过快|并发上限|超出配额|配额不足/i.test(message)) return 'RATE_LIMIT';
  if (/quota|capacity|overloaded|unavailable|server[ _-]*error|internal[ _-]*error|\b50[0234]\b|负载|饱和|满载|繁忙|暂时不可用|无可用|渠道.*(?:不足|耗尽|不可用)|稍后重试|服务不可用/i.test(message)) return 'SERVER';
  return 'PROVIDER';
}

/**
 * 把事件流翻译成 chunk 流。
 * @param events - 解析后的 SSE 事件对象流。
 * @returns StreamChunk 异步迭代器。
 */
export async function* translateResponses(events) {
  /** 本适配器分配的块序号。 */
  let nextIndex = 0;
  /** item.id → 已开启的块。 */
  const open = new Map();
  /** 已经产出过的块（用于空响应判断与 finish 归类）。 */
  const closed = [];
  let sawToolCall = false;
  let usage;
  let finishReason;
  let settled = false;

  for await (const event of events) {
    const type = typeof event?.type === 'string' ? event.type : '';

    if (type === 'error') {
      // 有些中转的 error 帧只有 code 没有 message，只取 message 会得到一句
      // 无法归类的 "responses stream error"，把原始帧带出来才能定位。
      const detail = String(
        event.message ?? event.error?.message ?? `responses stream error: ${JSON.stringify(event).slice(0, 400)}`,
      );
      const metadata = [event.error?.code, event.error?.type, event.code].filter(Boolean).join(' ');
      const metadataCode = codeForStreamMessage(metadata);
      throw new LlmError(detail, ['AUTH', 'INVALID_REQUEST'].includes(metadataCode) ? metadataCode : codeForStreamMessage(`${metadata} ${detail}`));
    }
    if (type === 'response.failed') {
      // 这一帧经常只有一个空壳：`error` 里既没有 message 也没有 code。
      // 把 status / incomplete_details / 原始片段都拼进消息，否则上层只能看到
      // 一句没有信息量的 "responses stream failed"，无法判断是超限、过滤还是上游崩了。
      const response = event.response ?? {};
      const failure = response.error ?? {};
      const parts = [
        String(failure.message ?? '').trim(),
        failure.code ? `code=${failure.code}` : '',
        failure.type ? `type=${failure.type}` : '',
        response.status ? `status=${response.status}` : '',
        response.incomplete_details?.reason ? `incomplete=${response.incomplete_details.reason}` : '',
      ].filter((part) => part.length > 0);
      const message =
        parts.length > 0
          ? parts.join(' ')
          : `responses stream failed (empty failure): ${JSON.stringify(response).slice(0, 300)}`;
      const evidence = [failure.message, failure.code, failure.type, response.incomplete_details?.reason]
        .filter((part) => part != null && String(part).trim().length > 0).join(' ');
      const metadataCode = codeForStreamMessage([failure.code, failure.type].filter(Boolean).join(' '));
      const code = ['AUTH', 'INVALID_REQUEST'].includes(metadataCode) ? metadataCode : evidence ? codeForStreamMessage(evidence) : 'SERVER';
      throw new LlmError(message, code);
    }

    if (type === 'response.output_item.added') {
      const item = event.item ?? {};
      const index = nextIndex++;
      const state = {
        index, itemId: item.id, itemType: item.type,
        callId: item.call_id ?? item.id ?? `call_${index}`,
        toolName: item.name ?? '',
        initialArguments: typeof item.arguments === 'string' ? item.arguments : '',
        text: '', arguments: '', finalArguments: undefined,
      };
      open.set(item.id ?? `#${index}`, state);

      if (item.type === 'function_call') {
        sawToolCall = true;
        yield { type: 'block-start', index, blockType: 'tool-call' };
        yield {
          type: 'tool-call-delta',
          index,
          id: state.callId,
          name: state.toolName,
          argumentsDelta: '',
        };
      } else if (item.type === 'reasoning') {
        yield { type: 'block-start', index, blockType: 'reasoning' };
      } else {
        yield { type: 'block-start', index, blockType: 'text' };
      }
      continue;
    }

    if (type === 'response.output_text.delta') {
      const state = stateOf(open, event);
      if (state === undefined) continue;
      const delta = String(event.delta ?? '');
      if (delta.length === 0) continue;
      state.text += delta;
      yield { type: 'text-delta', index: state.index, text: delta };
      continue;
    }

    if (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') {
      const state = stateOf(open, event);
      if (state === undefined) continue;
      const delta = String(event.delta ?? '');
      if (delta.length === 0) continue;
      state.text += delta;
      yield { type: 'reasoning-delta', index: state.index, text: delta };
      continue;
    }

    if (type === 'response.function_call_arguments.delta') {
      const state = stateOf(open, event);
      if (state === undefined) continue;
      const delta = String(event.delta ?? '');
      if (delta.length === 0) continue;
      state.arguments += delta;
      yield {
        type: 'tool-call-delta',
        index: state.index,
        id: state.callId,
        argumentsDelta: delta,
      };
      continue;
    }

    if (type === 'response.function_call_arguments.done') {
      const state = stateOf(open, event);
      if (state !== undefined && typeof event.arguments === 'string') state.finalArguments = event.arguments;
      continue;
    }

    if (type === 'response.output_item.done') {
      const item = event.item ?? {};
      const key = item.id ?? '';
      const state = open.get(key);
      if (state === undefined) continue;
      open.delete(key);
      yield* closeBlock(state, item);
      closed.push(state);
      continue;
    }

    if (TERMINAL_EVENTS.has(type)) {
      const response = event.response ?? {};
      if (response.usage !== undefined) usage = usageOf(response.usage);
      if (response.status === 'incomplete') finishReason = { kind: 'max-tokens' };
      // 中转偶尔不发 output_item.done，这里补上，否则客户端看不到完整块。
      const finalItems = Array.isArray(response.output) ? response.output : [];
      for (const [key, state] of [...open.entries()]) {
        open.delete(key);
        const item = finalItems.find((candidate) => candidate?.id === state.itemId && state.itemId !== undefined)
          ?? finalItems.find((candidate) => candidate?.type === 'function_call' && candidate.call_id === state.callId)
          ?? {};
        yield* closeBlock(state, item);
        closed.push(state);
      }
      settled = true;
      break;
    }
  }

  if (!settled) {
    throw new LlmError('responses stream ended before a terminal event', 'STREAM_CLOSED');
  }
  if (closed.length === 0) {
    throw new LlmError('responses stream produced no content', 'EMPTY_RESPONSE');
  }

  if (usage !== undefined) yield { type: 'usage', usage };

  yield {
    type: 'finish',
    reason: sawToolCall ? { kind: 'tool-calls' } : (finishReason ?? { kind: 'stop' }),
  };
}

/** 从事件的 item_id 找到已开启的块。 */
function stateOf(open, event) {
  const key = event.item_id ?? event.item?.id ?? '';
  return open.get(key);
}

/**
 * 收尾一个块，产出 block-end。
 * @param state - 该块累积的状态。
 * @param item - provider 给出的最终 item（可能为空）。
 */
function* closeBlock(state, item) {
  if (state.itemType === 'function_call') {
    const callId = typeof item.call_id === 'string' && item.call_id.length > 0 ? item.call_id : state.callId;
    const name = typeof item.name === 'string' && item.name.length > 0 ? item.name : state.toolName;
    // A canonical completed value recovers omitted or partially delivered deltas.
    const args = [item.arguments, state.finalArguments, state.arguments, state.initialArguments]
      .find((value) => typeof value === 'string' && value.length > 0) ?? '{}';
    yield {
      type: 'block-end',
      index: state.index,
      block: {
        type: 'tool-call',
        id: callId,
        name,
        arguments: args,
      },
    };
    return;
  }
  if (state.itemType === 'reasoning') {
    yield { type: 'block-end', index: state.index, block: { type: 'reasoning', text: state.text } };
    return;
  }
  yield { type: 'block-end', index: state.index, block: { type: 'text', text: state.text } };
}

/** Responses 的 usage → dsh 的 TokenUsage（两个计数字段互斥口径）。 */
function usageOf(raw) {
  const input = Number(raw.input_tokens ?? 0);
  const output = Number(raw.output_tokens ?? 0);
  const cached = Number(raw.input_tokens_details?.cached_tokens ?? 0);
  const reasoning = Number(raw.output_tokens_details?.reasoning_tokens ?? 0);
  const usage = {
    // dsh 的 inputTokens 是「未命中缓存」的部分，缓存单列。
    inputTokens: Math.max(0, input - cached),
    outputTokens: output,
  };
  if (Number.isFinite(raw.total_tokens)) usage.totalTokens = Number(raw.total_tokens);
  if (cached > 0) usage.cacheReadTokens = cached;
  if (reasoning > 0) usage.reasoningTokens = reasoning;
  return usage;
}
