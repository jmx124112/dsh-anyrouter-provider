/**
 * Anthropic Messages 的 SSE 事件 → dsh 的 StreamChunk。
 *
 * 契约与 responses 那条路一致：block-start → 若干 delta → block-end，
 * 最后一条 usage 和一条 finish。Messages 的 `index` 本身就是从 0 递增的
 * 块序号，直接沿用，不另开一套编号。
 */

import { LlmError } from '@deepseek-ai/dsh-llm';

/** 流内错误按内容归类，理由同 responses 那条路。 */
function codeForStreamMessage(text) {
  const message = String(text ?? '');
  if (/rate.?limit|exceeded|too many requests|\b429\b|限流|频率|请求过快|并发上限|超出配额/i.test(message)) return 'RATE_LIMIT';
  if (/overloaded|unavailable|capacity|\b50[234]\b|负载|饱和|满载|上限|繁忙|无可用|渠道|稍后重试/i.test(message)) return 'SERVER';
  if (/invalid|unsupported|context|too long|\b400\b|无效|不支持|上下文|过长/i.test(message)) return 'INVALID_REQUEST';
  // 兜底不放 PROVIDER：中转的未知错误绝大多数是一次性的容量/网关抖动，
  // 归成不可重试会把整轮对话直接打挂；归 SERVER 最多多试几次。
  return 'SERVER';
}

/** Anthropic 的 stop_reason → dsh 的 FinishReason。 */
function finishOf(stopReason, sawToolCall) {
  if (sawToolCall || stopReason === 'tool_use') return { kind: 'tool-calls' };
  if (stopReason === 'max_tokens') return { kind: 'max-tokens' };
  return { kind: 'stop' };
}

/**
 * 把 Messages 事件流翻译成 chunk 流。
 * @param events - 解析后的 SSE 事件对象流。
 * @returns StreamChunk 异步迭代器。
 */
export async function* translateAnthropic(events) {
  /** wire index → 该块累积的状态。 */
  const open = new Map();
  const closed = [];
  let sawToolCall = false;
  let usage;
  let stopReason;
  let settled = false;

  for await (const event of events) {
    const type = typeof event?.type === 'string' ? event.type : '';

    if (type === 'error') {
      const detail = String(event.error?.message ?? 'messages stream error');
      throw new LlmError(detail, codeForStreamMessage(`${detail} ${event.error?.type ?? ''}`));
    }

    if (type === 'message_start') {
      const raw = event.message?.usage ?? {};
      usage = usageOf(raw, usage);
      continue;
    }

    if (type === 'content_block_start') {
      const index = Number(event.index ?? open.size);
      const block = event.content_block ?? {};
      const state = { index, type: block.type, text: '', json: '', id: block.id, name: block.name };
      open.set(index, state);

      if (block.type === 'tool_use') {
        sawToolCall = true;
        yield { type: 'block-start', index, blockType: 'tool-call' };
        yield {
          type: 'tool-call-delta',
          index,
          id: block.id ?? `call_${index}`,
          name: block.name ?? '',
          argumentsDelta: '',
        };
      } else if (block.type === 'thinking' || block.type === 'redacted_thinking') {
        yield { type: 'block-start', index, blockType: 'reasoning' };
      } else {
        yield { type: 'block-start', index, blockType: 'text' };
      }
      continue;
    }

    if (type === 'content_block_delta') {
      const state = open.get(Number(event.index));
      if (state === undefined) continue;
      const delta = event.delta ?? {};

      if (delta.type === 'text_delta') {
        const text = String(delta.text ?? '');
        if (text.length === 0) continue;
        state.text += text;
        yield { type: 'text-delta', index: state.index, text };
      } else if (delta.type === 'input_json_delta') {
        const chunk = String(delta.partial_json ?? '');
        if (chunk.length === 0) continue;
        state.json += chunk;
        yield {
          type: 'tool-call-delta',
          index: state.index,
          id: state.id ?? `call_${state.index}`,
          argumentsDelta: chunk,
        };
      } else if (delta.type === 'thinking_delta') {
        const text = String(delta.thinking ?? '');
        if (text.length === 0) continue;
        state.text += text;
        yield { type: 'reasoning-delta', index: state.index, text };
      }
      continue;
    }

    if (type === 'content_block_stop') {
      const index = Number(event.index);
      const state = open.get(index);
      if (state === undefined) continue;
      open.delete(index);
      yield { type: 'block-end', index, block: closeBlock(state) };
      closed.push(state);
      continue;
    }

    if (type === 'message_delta') {
      const raw = event.usage ?? {};
      usage = usageOf(raw, usage);
      if (event.delta?.stop_reason != null) stopReason = String(event.delta.stop_reason);
      continue;
    }

    if (type === 'message_stop') {
      settled = true;
      break;
    }
  }

  if (!settled) {
    throw new LlmError('messages stream ended before message_stop', 'STREAM_CLOSED');
  }

  // 中转可能不发 content_block_stop，收尾补齐。
  for (const [index, state] of [...open.entries()]) {
    open.delete(index);
    yield { type: 'block-end', index, block: closeBlock(state) };
    closed.push(state);
  }

  if (closed.length === 0) {
    throw new LlmError('messages stream produced no content', 'EMPTY_RESPONSE');
  }

  if (usage !== undefined) yield { type: 'usage', usage };

  yield { type: 'finish', reason: finishOf(stopReason, sawToolCall) };
}

/** 一个块收尾时的完整内容。 */
function closeBlock(state) {
  if (state.type === 'tool_use') {
    return {
      type: 'tool-call',
      id: state.id ?? `call_${state.index}`,
      name: state.name ?? '',
      arguments: state.json.length > 0 ? state.json : '{}',
    };
  }
  if (state.type === 'thinking' || state.type === 'redacted_thinking') {
    return { type: 'reasoning', text: state.text };
  }
  return { type: 'text', text: state.text };
}

/** Messages 的 usage 累计（message_start 给输入，message_delta 给输出）。 */
function usageOf(raw, previous) {
  const usage = previous ?? { inputTokens: 0, outputTokens: 0 };
  const input = Number(raw.input_tokens ?? 0);
  const output = Number(raw.output_tokens ?? 0);
  const cacheRead = Number(raw.cache_read_input_tokens ?? 0);
  const cacheWrite = Number(raw.cache_creation_input_tokens ?? 0);

  // dsh 的 inputTokens 是未命中缓存的部分，缓存单列。
  if (input > 0) usage.inputTokens = Math.max(0, input - cacheRead);
  if (output > 0) usage.outputTokens = output;
  if (cacheRead > 0) usage.cacheReadTokens = cacheRead;
  if (cacheWrite > 0) usage.cacheWriteTokens = cacheWrite;
  usage.totalTokens =
    usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0);
  return usage;
}
