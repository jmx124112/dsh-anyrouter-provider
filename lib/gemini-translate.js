import { randomUUID } from 'node:crypto';
import { LlmError } from '@deepseek-ai/dsh-llm';
import { codeForStreamMessage } from './translate.js';

function errorOf(event) {
  const raw = event.error ?? event;
  const detail = String(raw.message ?? `Gemini stream error: ${JSON.stringify(event).slice(0, 400)}`);
  const status = String(raw.status ?? raw.type ?? event.code ?? raw.code ?? '');
  const native = {
    UNAUTHENTICATED: 'AUTH', PERMISSION_DENIED: 'AUTH', INVALID_ARGUMENT: 'INVALID_REQUEST',
    NOT_FOUND: 'NOT_FOUND', RESOURCE_EXHAUSTED: 'RATE_LIMIT', DEADLINE_EXCEEDED: 'TIMEOUT',
    INTERNAL: 'SERVER', UNAVAILABLE: 'SERVER', 401: 'AUTH', 403: 'AUTH', 404: 'NOT_FOUND',
    400: 'INVALID_REQUEST', 429: 'RATE_LIMIT', 500: 'SERVER', 503: 'SERVER',
  }[status];
  const metadata = codeForStreamMessage(status);
  return new LlmError(detail, native ?? (['AUTH', 'INVALID_REQUEST'].includes(metadata)
    ? metadata : codeForStreamMessage(`${status} ${detail}`)));
}

function count(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function usageOf(raw) {
  const input = count(raw.promptTokenCount);
  const cached = count(raw.cachedContentTokenCount);
  const reasoning = count(raw.thoughtsTokenCount);
  const output = count(raw.candidatesTokenCount) + reasoning;
  return {
    inputTokens: Math.max(0, input - cached), outputTokens: output,
    ...(typeof raw.totalTokenCount === 'number' ? { totalTokens: count(raw.totalTokenCount) } : {}),
    ...(cached ? { cacheReadTokens: cached } : {}),
    ...(reasoning ? { reasoningTokens: reasoning } : {}),
  };
}

/** Gemini emits complete function-call objects, while text parts are incremental. */
export async function* translateGemini(events) {
  const states = [];
  let current;
  let usage;
  let rawUsage = {};
  let finishReason;
  let responseId;
  let settled = false;
  let sawToolCall = false;
  const pendingParts = [];

  for await (const event of events) {
    if (event?.error || event?.type === 'error') throw errorOf(event);
    if (event?.responseId) responseId = event.responseId;
    if (event?.usageMetadata) {
      rawUsage = { ...rawUsage, ...event.usageMetadata };
      usage = usageOf(rawUsage);
    }
    if (event?.promptFeedback?.blockReason && event.promptFeedback.blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
      throw new LlmError(`Gemini prompt blocked: ${event.promptFeedback.blockReason}`, 'PROVIDER');
    }
    // Keep consuming repeated terminal and usage-only frames, without duplicating content.
    if (settled) continue;
    const candidates = event?.candidates;
    if (candidates !== undefined && !Array.isArray(candidates)) {
      throw new LlmError('Unsupported Gemini candidates structure', 'PROVIDER');
    }
    if (candidates?.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
      throw new LlmError('Unsupported Gemini candidate structure', 'PROVIDER');
    }
    const candidate = candidates?.find((item, position) => (item.index ?? position) === 0);
    if (!candidate) continue;
    const parts = candidate.content?.parts ?? [];
    if (!Array.isArray(parts)) throw new LlmError('Unsupported Gemini content.parts structure', 'PROVIDER');
    for (const part of parts) {
      if (!part || typeof part !== 'object' || Array.isArray(part)) {
        throw new LlmError('Unsupported Gemini response part structure', 'PROVIDER');
      }
      // Some gateways emit an empty placeholder part between content deltas.
      if (Object.keys(part).length === 0) continue;
      let type;
      if (part.functionCall) type = 'tool-call';
      else if (typeof part.text === 'string') type = part.thought === true ? 'reasoning' : 'text';
      else if (typeof part.thoughtSignature === 'string' && Object.keys(part).every((key) => ['thoughtSignature', 'thought'].includes(key))) {
        (current ? current.parts : pendingParts).push(structuredClone(part));
        continue;
      } else {
        throw new LlmError(`Unsupported Gemini response part: ${Object.keys(part ?? {}).join(', ')}`, 'PROVIDER');
      }
      if (type !== 'tool-call' && part.text.length === 0) {
        if (part.thoughtSignature && current) current.parts.push(structuredClone(part));
        continue;
      }
      if (type === 'tool-call' || current?.type !== type) {
        current = { index: states.length, type, text: '', parts: pendingParts.splice(0) };
        states.push(current);
        yield { type: 'block-start', index: current.index, blockType: type };
      }
      current.parts.push(structuredClone(part));
      if (type === 'tool-call') {
        const call = part.functionCall;
        if (typeof call.name !== 'string' || !call.name || (call.args != null && (typeof call.args !== 'object' || Array.isArray(call.args)))) {
          throw new LlmError('Unsupported Gemini functionCall structure', 'PROVIDER');
        }
        current.id = call.id || `gemini_${randomUUID()}`;
        current.name = call.name;
        current.arguments = JSON.stringify(call.args ?? {});
        sawToolCall = true;
        yield { type: 'tool-call-delta', index: current.index, id: current.id, name: current.name, argumentsDelta: current.arguments };
      } else {
        current.text += part.text;
        yield { type: type === 'text' ? 'text-delta' : 'reasoning-delta', index: current.index, text: part.text };
      }
    }
    if (candidate.finishReason && candidate.finishReason !== 'FINISH_REASON_UNSPECIFIED') {
      finishReason = candidate.finishReason;
      if (!['STOP', 'MAX_TOKENS'].includes(finishReason)) {
        throw new LlmError(`Gemini generation stopped: ${finishReason}${candidate.finishMessage ? ` (${candidate.finishMessage})` : ''}`, 'PROVIDER');
      }
      settled = true;
    }
  }
  if (!settled) throw new LlmError('Gemini stream ended before a candidate finishReason', 'STREAM_CLOSED');
  if (!states.length) throw new LlmError('Gemini stream produced no content', 'EMPTY_RESPONSE');
  for (const state of states) {
    const block = state.type === 'tool-call'
      ? { type: 'tool-call', id: state.id, name: state.name, arguments: state.arguments }
      : { type: state.type, text: state.text };
    yield { type: 'block-end', index: state.index, block };
  }
  if (usage) yield { type: 'usage', usage };
  yield {
    type: 'finish',
    reason: { kind: finishReason === 'MAX_TOKENS' ? 'max-tokens' : sawToolCall ? 'tool-calls' : 'stop' },
    replayState: {
      response: { protocol: 'gemini', version: 1, finishReason, ...(responseId ? { responseId } : {}) },
      blocks: states.map((state) => ({ parts: state.parts })),
    },
  };
}
