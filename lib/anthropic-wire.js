/**
 * dsh 的消息/工具 → Anthropic Messages API（`/v1/messages`）的请求体。
 *
 * 与 responses 那条路的两个结构性差异：
 *   - system 是顶层字段，不是 messages 里的一条；
 *   - 工具结果必须作为 **user 消息内的 `tool_result` 块** 回传，且同一条
 *     user 消息可以携带多个结果，所以连续的结果要合并成一条。
 */

/** 一条 user 消息里能塞多个 tool_result，所以结果先攒着，遇到下一条消息再落。 */
function createMessageBuilder() {
  const messages = [];
  const pendingResults = [];

  const flushResults = () => {
    if (pendingResults.length === 0) return;
    // 移出独立批次，保留累加器引用，避免后续结果改写已输出消息。
    messages.push({ role: 'user', content: pendingResults.splice(0) });
  };

  return { messages, pendingResults, flushResults };
}

/** 取一段内容里所有可见文本。 */
function textOf(content) {
  const chunks = [];
  for (const block of content ?? []) {
    if (block.type === 'text' && typeof block.text === 'string') chunks.push(block.text);
  }
  return chunks.join('\n');
}

/**
 * 把对话压成 Messages 的 `system` 字符串。
 * @param messages - 请求里的有序消息。
 * @param system - 一-shot 调用传入的 system 文本。
 * @returns 非空时返回拼接后的内容。
 */
export function buildSystem(messages, system) {
  const parts = [];
  if (typeof system === 'string' && system.trim().length > 0) parts.push(system.trim());
  for (const message of messages) {
    if (message.role !== 'system' && message.role !== 'developer') continue;
    const text = textOf(message.content);
    if (text.length > 0) parts.push(text);
  }
  return parts.length === 0 ? undefined : parts.join('\n\n');
}

/**
 * 消息 → Messages 的 `messages` 数组。
 * @param messages - 请求里的有序消息。
 * @param images - attachmentId → 已读取的请求版本（见 media.js）。
 * @returns 合法的 user/assistant 交替序列（工具结果已并入 user 消息）。
 */
export function buildMessages(messages, images) {
  const { messages: out, pendingResults, flushResults } = createMessageBuilder();

  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') continue;

    if (message.role === 'tool') {
      const text = textOf(message.content);
      pendingResults.push({
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: message.isError === true ? `[tool error] ${text}` : text,
        ...(message.isError === true ? { is_error: true } : {}),
      });
      continue;
    }

    // 任何非 tool 消息之前，先把攒下的结果作为一条 user 消息落下去。
    flushResults();

    if (message.role === 'user') {
      const content = [];
      for (const block of message.content ?? []) {
        if (block.type === 'text' && typeof block.text === 'string') {
          content.push({ type: 'text', text: block.text });
        } else if (block.type === 'image') {
          const prepared = images?.get(block.attachment?.attachmentId);
          if (prepared !== undefined && block.offloaded !== true) {
            // Messages 要纯 base64，不接受 data URL 前缀。
            content.push({
              type: 'image',
              source: { type: 'base64', media_type: prepared.mediaType, data: prepared.base64 },
            });
          } else {
            content.push({ type: 'text', text: '[image unavailable: the attachment could not be read]' });
          }
        } else if (block.type === 'file') {
          content.push({ type: 'text', text: '[file omitted: text-only route]' });
        }
      }
      if (content.length > 0) out.push({ role: 'user', content });
      continue;
    }

    if (message.role === 'assistant') {
      const content = [];
      const text = textOf(message.content);
      if (text.length > 0) content.push({ type: 'text', text });
      for (const block of message.content ?? []) {
        if (block.type !== 'tool-call') continue;
        content.push({
          type: 'tool_use',
          id: block.id,
          name: block.name,
          // tool_use 的 input 是对象；模型吐的是原始 JSON 串。
          input: parseArguments(block.arguments),
        });
      }
      // assistant 消息不允许空 content，整条空就跳过。
      if (content.length > 0) out.push({ role: 'assistant', content });
    }
  }

  flushResults();
  return out;
}

/** 解析工具参数；坏 JSON 时退化成空对象，别让一条历史把整轮打挂。 */
function parseArguments(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * dsh 的工具声明 → Messages 的 tools 数组。
 * @param tools - GenerateOptions.tools。
 * @returns tools 数组；无工具时为空。
 */
export function buildAnthropicTools(tools) {
  const out = [];
  for (const tool of tools ?? []) {
    if (!tool?.name) continue;
    const entry = { name: tool.name, input_schema: tool.parameters ?? { type: 'object', properties: {} } };
    if (typeof tool.description === 'string' && tool.description.length > 0) {
      entry.description = tool.description;
    }
    out.push(entry);
  }
  return out;
}

/**
 * 组装 Messages 请求体。
 *
 * `max_tokens` 是必填项：缺失会被 Anthropic 侧直接判 400，这里给一个保守的兜底。
 * @param options - GenerateOptions 的子集。
 * @param fallbackMaxTokens - 调用方没给时的输出上限。
 * @returns 可直接 JSON 化的请求体。
 */
export function buildAnthropicBody(options, fallbackMaxTokens = 8192) {
  const body = {
    model: options.model,
    max_tokens:
      typeof options.maxTokens === 'number' && options.maxTokens > 0
        ? options.maxTokens
        : fallbackMaxTokens,
    messages: buildMessages(options.messages, options.images),
    stream: true,
  };

  const system = buildSystem(options.messages, options.system);
  if (system !== undefined) body.system = system;

  const tools = buildAnthropicTools(options.tools);
  if (tools.length > 0) body.tools = tools;

  if (typeof options.temperature === 'number') body.temperature = options.temperature;

  // thinking 只能和 budget_tokens 一起出现，且 budget 必须小于 max_tokens；
  // 拿不准就不发，避免整轮因为一个可选字段被判 400。
  return body;
}
