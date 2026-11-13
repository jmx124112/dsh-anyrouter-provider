/**
 * dsh 的消息/工具 → OpenAI Responses API 的请求体。
 *
 * 这一层只做形状转换，不做 IO。刻意保持无状态，便于单独测试。
 */

/** 读不到字节时退化成占位文本，不让一张坏图拖垮整轮。 */
const IMAGE_PLACEHOLDER = '[image unavailable: the attachment could not be read]';

/**
 * 把对话里所有 system / developer 文本压成 instructions。
 *
 * Responses API 只认顶层 instructions；把 system 消息塞回 `messages`
 * 会变成中途插 system，而这正是中转会拒绝的形态之一。
 * @param messages - 请求里的有序消息。
 * @param system - 一-shot 调用传入的 system 文本。
 * @returns 非空时返回拼接后的字符串，否则 undefined。
 */
export function buildInstructions(messages, system) {
  const parts = [];
  if (typeof system === 'string' && system.trim().length > 0) parts.push(system.trim());
  for (const message of messages) {
    if (message.role !== 'system' && message.role !== 'developer') continue;
    const text = textOf(message.content);
    if (text.length > 0) parts.push(text);
  }
  return parts.length === 0 ? undefined : parts.join('\n\n');
}

/** 取一段内容里所有可见文本，按顺序拼接。 */
function textOf(content) {
  const chunks = [];
  for (const block of content ?? []) {
    if (block.type === 'text' && typeof block.text === 'string') chunks.push(block.text);
  }
  return chunks.join('\n');
}

/**
 * 消息 → Responses 的 `input` 数组。
 *
 * assistant 的文本与 tool-call 要拆成不同的 input 项：function_call 是
 * 顶层项，不能挂在 assistant 消息的 content 里。
 * @param messages - 请求里的有序消息。
 * @param images - attachmentId → 已读取的请求版本（见 media.js）。
 * @returns input 项数组。
 */
export function buildInput(messages, images) {
  const items = [];

  for (const message of messages) {
    if (message.role === 'system' || message.role === 'developer') continue;

    if (message.role === 'user') {
      const content = [];
      for (const block of message.content ?? []) {
        if (block.type === 'text' && typeof block.text === 'string') {
          content.push({ type: 'input_text', text: block.text });
        } else if (block.type === 'image') {
          const prepared = images?.get(block.attachment?.attachmentId);
          if (prepared !== undefined && block.offloaded !== true) {
            content.push({ type: 'input_image', image_url: prepared.dataUrl });
          } else {
            content.push({ type: 'input_text', text: IMAGE_PLACEHOLDER });
          }
        } else if (block.type === 'file') {
          content.push({ type: 'input_text', text: '[file omitted: text-only route]' });
        }
      }
      if (content.length > 0) items.push({ role: 'user', content });
      continue;
    }

    if (message.role === 'assistant') {
      const text = textOf(message.content);
      if (text.length > 0) {
        // 必须带 `type: "message"`：不带时该中转对任何 assistant 回传一律回
        // 400（content 用字符串或数组都一样），带上就正常。实测 3/3 接受。
        items.push({
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text }],
        });
      }
      for (const block of message.content ?? []) {
        if (block.type !== 'tool-call') continue;
        items.push({
          type: 'function_call',
          call_id: block.id,
          name: block.name,
          arguments: block.arguments ?? '',
        });
      }
      continue;
    }

    if (message.role === 'tool') {
      const text = textOf(message.content);
      items.push({
        type: 'function_call_output',
        call_id: message.toolCallId,
        output: message.isError === true ? `[tool error] ${text}` : text,
      });
    }
  }

  return items;
}

/**
 * dsh 的工具声明 → Responses 的 tools 数组。
 * @param tools - GenerateOptions.tools。
 * @returns tools 数组；无工具时为空数组（调用方按需省略该字段）。
 */
export function buildTools(tools) {
  const out = [];
  for (const tool of tools ?? []) {
    if (!tool?.name) continue;
    const entry = { type: 'function', name: tool.name, strict: false };
    if (typeof tool.description === 'string' && tool.description.length > 0) {
      entry.description = tool.description;
    }
    if (tool.parameters !== undefined) entry.parameters = tool.parameters;
    out.push(entry);
  }
  return out;
}

/**
 * 组装完整请求体。
 *
 * 三个字段是和 this relay 绑定的硬约束，别随手改：
 *   - `store: true` —— 该中转对 `store` 缺失或 false 回 520 空响应；
 *   - 不带 `include: ["reasoning.encrypted_content"]` —— 带上会 400
 *     `invalid_encrypted_content`；
 *   - `reasoning` 只给 `effort`，不带 `summary` —— 带 summary 中转上游 400。
 * @param options - GenerateOptions 的子集。
 * @returns 可直接 JSON 化的请求体。
 */
export function buildBody(options) {
  const body = {
    model: options.model,
    input: buildInput(options.messages, options.images),
    stream: true,
    store: true,
    prompt_cache_key: String(options.sessionId ?? 'dsh-session'),
  };

  const instructions = buildInstructions(options.messages, options.system);
  if (instructions !== undefined) body.instructions = instructions;

  const tools = buildTools(options.tools);
  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  // Responses 拒绝过小的输出预算，这里抬到下限以上。
  if (typeof options.maxTokens === 'number' && options.maxTokens > 0) {
    body.max_output_tokens = Math.max(options.maxTokens, 16);
  }
  if (typeof options.temperature === 'number') body.temperature = options.temperature;

  if (typeof options.reasoningEffort === 'string' && options.reasoningEffort !== 'off') {
    body.reasoning = { effort: options.reasoningEffort };
  }

  return body;
}
