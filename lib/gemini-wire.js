import { LlmError } from '@deepseek-ai/dsh-llm';
import { buildInstructions } from './wire.js';

/** Replace only a trailing API version, retaining an explicitly configured proxy prefix. */
export function geminiEndpoint(baseURL, model) {
  const url = new URL(baseURL);
  const prefix = url.pathname.replace(/\/+$/, '').replace(/\/v1(?:beta)?$/, '');
  const id = String(model).replace(/^models\//, '');
  if (!id) throw new LlmError('Gemini model id is empty', 'INVALID_REQUEST');
  url.pathname = `${prefix}/v1beta/models/${encodeURIComponent(id)}:streamGenerateContent`;
  url.search = '?alt=sse';
  url.hash = '';
  return url.href;
}

function argumentsOf(raw) {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw || '{}') : raw ?? {};
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* Report malformed history rather than silently calling a different tool. */ }
  throw new LlmError('Gemini functionCall arguments must be a JSON object', 'INVALID_REQUEST');
}

function textOf(content) {
  return (content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n');
}

/** Replay native parts, including opaque thought signatures, through dsh's supported envelope. */
function replayParts(message, position, model) {
  const replay = message.source?.replayState;
  if (replay?.response?.protocol !== 'gemini' || replay.response.version !== 1) return undefined;
  if (message.source?.model && message.source.model !== model) return undefined;
  if (!Array.isArray(replay.blocks) || replay.blocks.length !== message.content.length) return undefined;
  const parts = replay.blocks[position]?.parts;
  return Array.isArray(parts) && parts.length ? structuredClone(parts) : undefined;
}

export function buildGeminiContents(messages, images, model) {
  const contents = [];
  const calls = new Map();
  function append(role, parts) {
    if (!parts.length) return;
    const last = contents.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  }

  for (const message of messages ?? []) {
    if (message.role === 'system' || message.role === 'developer') continue;
    if (message.role === 'tool') {
      const call = calls.get(message.toolCallId);
      if (!call) throw new LlmError(`Gemini functionResponse has no matching functionCall: ${message.toolCallId}`, 'INVALID_REQUEST');
      append('user', [{ functionResponse: {
        name: call.name,
        ...(call.id ? { id: call.id } : {}),
        response: { [message.isError === true ? 'error' : 'output']: textOf(message.content) },
      } }]);
      continue;
    }
    if (message.role !== 'user' && message.role !== 'assistant') {
      throw new LlmError(`Unsupported Gemini message role: ${message.role}`, 'INVALID_REQUEST');
    }
    const parts = [];
    for (const [position, block] of (message.content ?? []).entries()) {
      const native = message.role === 'assistant' ? replayParts(message, position, model) : undefined;
      if (block.type === 'tool-call') {
        if (message.role !== 'assistant' || !block.name) throw new LlmError('Invalid Gemini functionCall history', 'INVALID_REQUEST');
        const replayCall = native?.find((part) => part.functionCall)?.functionCall;
        if (replayCall && (replayCall.name !== block.name || JSON.stringify(replayCall.args ?? {}) !== JSON.stringify(argumentsOf(block.arguments)))) {
          throw new LlmError('Gemini replay functionCall differs from stored tool call', 'INVALID_REQUEST');
        }
        const call = replayCall ?? { name: block.name, args: argumentsOf(block.arguments), ...(block.id ? { id: block.id } : {}) };
        calls.set(block.id, { name: call.name, id: call.id });
        parts.push(...(native ?? [{ functionCall: call }]));
      } else if (native) {
        parts.push(...native);
      } else if (block.type === 'text') {
        parts.push({ text: block.text });
      } else if (block.type === 'reasoning') {
        // Plain reasoning without native replay is display-only, as on the existing routes.
      } else if (block.type === 'image' && message.role === 'user') {
        const prepared = images?.get(block.attachment?.attachmentId);
        parts.push(prepared && block.offloaded !== true
          ? { inlineData: { mimeType: prepared.mediaType, data: prepared.base64 } }
          : { text: '[image unavailable: the attachment could not be read]' });
      } else if (block.type === 'file') {
        parts.push({ text: '[file omitted: text-only route]' });
      } else {
        throw new LlmError(`Unsupported Gemini content block: ${block.type}`, 'INVALID_REQUEST');
      }
    }
    append(message.role === 'assistant' ? 'model' : 'user', parts);
  }
  return contents;
}

export function buildGeminiBody(options) {
  const body = { contents: buildGeminiContents(options.messages, options.images, options.model) };
  const instructions = buildInstructions(options.messages ?? [], options.system);
  if (instructions !== undefined) body.systemInstruction = { parts: [{ text: instructions }] };
  const declarations = (options.tools ?? []).filter((tool) => tool?.name).map((tool) => ({
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    // Native Gemini accepts JSON Schema directly, avoiding lossy OpenAPI-schema conversion.
    parametersJsonSchema: tool.parameters ?? { type: 'object', properties: {} },
  }));
  if (declarations.length) body.tools = [{ functionDeclarations: declarations }];
  const config = {};
  if (typeof options.maxTokens === 'number' && options.maxTokens > 0) config.maxOutputTokens = options.maxTokens;
  if (typeof options.temperature === 'number') config.temperature = options.temperature;
  if (Array.isArray(options.stop) && options.stop.length) config.stopSequences = options.stop;
  if (Object.keys(config).length) body.generationConfig = config;
  return body;
}
