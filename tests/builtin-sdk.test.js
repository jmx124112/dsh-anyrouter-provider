import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { sdkSkip, sdkImport, loadWorkspace } from './sdk-loader.js';

const workspace = !sdkSkip ? await loadWorkspace(new URL('../lib/adapter.js', import.meta.url)) : {};
const llm = !sdkSkip ? await sdkImport('@deepseek-ai/dsh-llm') : {};
const key = 'synthetic-sdk-test-key';
const text = text => ({ type: 'text', text });
const user = () => llm.createUserMessage({ content: [text('Use check and report its result.')], source: { kind: 'human' } });
const tool = { name: 'check', description: 'Read a synthetic value', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false } };
function settings(baseURL) {
  return { baseURL, apiKeyEnv: 'SYNTHETIC_KEY', codexMode: true, defaultReasoningEffort: 'auto',
    defaultContextWindow: 200000, requestTimeoutMs: 30000, maxOutputTokens: 256, anthropicMaxTokens: 8192,
    models: [{ id: 'gpt-6.1-sol', protocol: 'responses' }, { id: 'claude-opus-4-6', protocol: 'anthropic' }, { id: 'gemini-4-neon', protocol: 'gemini' }],
    visibleModels: [], retry: { mode: 'normal', maxRetries: 0 } };
}
function responseEvents(call, suffix = '') {
  const item = call ? { type: 'function_call', id: 'fc_check', call_id: 'call_check', name: 'check', arguments: '{"value":"test"}', status: 'completed' }
    : { type: 'message', id: 'msg_result', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'result' + suffix, annotations: [] }] };
  return [
    { type: 'response.created', response: { id: 'resp_test', status: 'in_progress', model: 'gpt-6.1-sol', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, ...(call ? { arguments: '' } : { content: [] }) } },
    ...(call ? [{ type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: item.arguments }]
      : [{ type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }, { type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'result' + suffix }]),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_test', status: 'completed', model: 'gpt-6.1-sol', output: [item], usage: { input_tokens: 10, output_tokens: 4, total_tokens: 14 } } },
  ];
}
function anthropicEvents(call) {
  const block = call ? { type: 'tool_use', id: 'call_check', name: 'check', input: {} } : { type: 'text', text: '' };
  return [{ type: 'message_start', message: { id: 'msg_test', type: 'message', role: 'assistant', content: [], model: 'claude-opus-4-6', usage: { input_tokens: 10, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta: call ? { type: 'input_json_delta', partial_json: '{"value":"test"}' } : { type: 'text_delta', text: 'result' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 4 } },
    { type: 'message_stop' }];
}
function googleEvents(call) {
  return [{ responseId: 'google_test', candidates: [{ index: 0, content: { role: 'model', parts: call
    ? [{ functionCall: { id: 'call_check', name: 'check', args: { value: 'test' } }, thoughtSignature: 'b3BhcXVlLWdlbWluaS1zaWduYXR1cmU=' }]
    : [{ text: 'result' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 } }];
}
async function server(t, reply) {
  const requests = [];
  const errors = [];
  const upstream = createServer(async (req, res) => {
    try {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const request = { url: req.url, headers: req.headers, body: JSON.parse(raw) };
      requests.push(request);
      const answer = await reply(request, requests.length);
      res.writeHead(answer.status ?? 200, { 'Content-Type': answer.status ? 'application/json' : 'text/event-stream', Connection: 'close', ...answer.headers });
      res.end(answer.status ? JSON.stringify(answer.body) : answer.events.map(event => `${event.type ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join(''));
    } catch (error) { errors.push(error); res.writeHead(500); res.end('{}'); }
  });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  t.after(async () => { upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve)); assert.deepEqual(errors, []); });
  return { requests, baseURL: `http://127.0.0.1:${upstream.address().port}/v1` };
}
async function generate(adapter, options) {
  const assembler = new llm.BlockAssembler();
  const chunks = [];
  for await (const chunk of adapter.stream(options)) { chunks.push(chunk); assembler.push(chunk); }
  return { chunks, message: assembler.message({ provider: 'anyrelay', model: options.model, replayState: assembler.replayState }), assembler };
}

for (const [protocol, model, path] of [
  ['responses', 'gpt-6.1-sol', '/v1/responses'],
  ['anthropic', 'claude-opus-4-6', '/v1/messages'],
  ['gemini', 'gemini-4-neon', '/v1beta/models/gemini-4-neon:generateContent'],
]) test(`real SDK ${protocol}: tool execution result and durable replay`, { skip: sdkSkip, timeout: 30000 }, async t => {
  // Gemini is fetched non-streamed: the relay answers one JSON body, not SSE frames.
  const upstream = await server(t, (_request, n) => protocol === 'gemini'
    ? { status: 200, body: googleEvents(n === 1)[0] }
    : { events: protocol === 'responses' ? responseEvents(n === 1) : anthropicEvents(n === 1) });
  const config = settings(upstream.baseURL);
  const adapter = new workspace.AnyRouterAdapter({ options: () => config, resolveApiKey: async () => key });
  const options = { provider: 'anyrelay', model, sessionId: 'stable-session', system: 'HOST_LAYER', tools: [tool], messages: [user()] };
  const first = await generate(adapter, options);
  assert.equal(first.assembler.finish.kind, 'tool-calls');
  const call = first.message.content.find(block => block.type === 'tool-call');
  assert.equal(call.name, 'check');
  assert.deepEqual(JSON.parse(call.arguments), { value: 'test' });
  assert.ok(first.chunks.some(chunk => chunk.type === 'tool-call-delta' && chunk.id === call.id));
  assert.equal(first.message.source.replayState.response.kind, 'pi-ai');
  assert.equal(first.message.source.replayState.response.provider, 'anyrelay');
  const result = llm.createToolResultMessage({ callId: call.id, content: [text('executed:test')], isError: false });
  const second = await generate(adapter, { ...options, messages: [...options.messages, first.message, result] });
  assert.equal(second.assembler.finish.kind, 'stop');
  assert.equal(second.message.content.find(block => block.type === 'text').text, 'result');
  assert.equal(upstream.requests.length, 2);
  for (const request of upstream.requests) {
    assert.equal(new URL(request.url, upstream.baseURL).pathname, path.split('?')[0]);
    if (protocol === 'gemini') assert.equal(new URL(request.url, upstream.baseURL).searchParams.has('alt'), false);
    assert.equal(protocol === 'gemini' ? request.headers['x-goog-api-key'] : protocol === 'anthropic' ? request.headers['x-api-key'] : request.headers.authorization, protocol === 'responses' ? `Bearer ${key}` : key);
  }
  const replay = upstream.requests[1].body;
  if (protocol === 'responses') {
    assert.equal(replay.store, true); assert.equal(replay.stream, true); assert.equal(replay.prompt_cache_key, 'stable-session');
    assert.ok(Array.isArray(replay.input)); assert.equal(replay.include, undefined); assert.equal(replay.reasoning?.summary, undefined);
    assert.match(JSON.stringify(replay), /HOST_LAYER/);
    const output = replay.input.find(item => item.type === 'function_call_output'); assert.equal(output.call_id, 'call_check'); assert.match(output.output, /executed:test/);
  } else if (protocol === 'anthropic') {
    assert.equal(replay.max_tokens, 256); assert.match(JSON.stringify(replay.system), /HOST_LAYER/);
    const output = replay.messages.flatMap(message => message.content).find(block => block.type === 'tool_result'); assert.equal(output.tool_use_id, call.id); assert.match(JSON.stringify(output.content), /executed:test/);
  } else {
    const parts = replay.contents.flatMap(message => message.parts);
    assert.equal(first.message.source.replayState.blocks.find(block => block.type === 'tool-call').thoughtSignature, 'b3BhcXVlLWdlbWluaS1zaWduYXR1cmU=');
    assert.equal(parts.find(part => part.functionCall).thoughtSignature, 'b3BhcXVlLWdlbWluaS1zaWduYXR1cmU=');
    assert.equal(parts.find(part => part.functionCall).functionCall.id, 'call_check');
    assert.equal(parts.find(part => part.functionResponse).functionResponse.id, 'call_check');
    assert.match(JSON.stringify(parts.find(part => part.functionResponse)), /executed:test/);
    assert.equal(replay.store, undefined); assert.equal(replay.input, undefined);
  }
});

test('prepared call freezes endpoint, model metadata, prompt and credential reference', { skip: sdkSkip }, async t => {
  const a = await server(t, () => ({ events: responseEvents(false, '-old') }));
  const b = await server(t, () => ({ events: responseEvents(false, '-new') }));
  const config = settings(a.baseURL);
  const refs = [];
  const adapter = new workspace.AnyRouterAdapter({ options: () => config, resolveApiKey: async frozen => { refs.push(frozen.apiKeyEnv); return key; } });
  const prepared = await adapter.prepareCall('anyrelay', 'gpt-6.1-sol');
  config.baseURL = b.baseURL; config.apiKeyEnv = 'NEW_REF'; config.codexMode = false;
  config.models[0].contextWindow = 64000;
  assert.equal(prepared.model.context.contextWindow, 200000);
  assert.equal((await adapter.resolveModel('anyrelay', 'gpt-6.1-sol')).context.contextWindow, 64000);
  const options = { provider: 'anyrelay', model: 'gpt-6.1-sol', tools: [tool], messages: [user()] };
  const old = []; for await (const chunk of prepared.stream(options)) old.push(chunk);
  await generate(adapter, options);
  assert.equal(a.requests.length, 1); assert.equal(b.requests.length, 1);
  assert.deepEqual(refs, ['SYNTHETIC_KEY', 'NEW_REF']);
  assert.match(JSON.stringify(a.requests[0].body), /Codex behavior adapted for dsh/);
  assert.doesNotMatch(JSON.stringify(b.requests[0].body), /Codex behavior adapted for dsh/);
});

for (const [status, code] of [[429, 'RATE_LIMIT'], [503, 'SERVER'], [401, 'AUTH'], [400, 'INVALID_REQUEST']]) {
  test(`real SDK HTTP ${status} yields dsh ${code}`, { skip: sdkSkip }, async t => {
    const upstream = await server(t, () => ({ status, body: { error: { message: 'fixture failure' } } }));
    const adapter = new workspace.AnyRouterAdapter({ options: () => settings(upstream.baseURL), resolveApiKey: async () => key });
    const { assembler } = await generate(adapter, { provider: 'anyrelay', model: 'gpt-6.1-sol', messages: [user()] });
    assert.equal(assembler.finish.kind, 'error'); assert.equal(assembler.finish.failure.code, code); assert.equal(upstream.requests.length, 1);
  });
}

test('real SDK truncated SSE is TRANSPORT; unknown error stays PI_AI_ERROR', { skip: sdkSkip }, async t => {
  const upstream = await server(t, (_request, n) => ({ events: n === 1 ? responseEvents(false).slice(0, -1) : [{ type: 'error', message: 'mysterious fixture failure' }] }));
  const adapter = new workspace.AnyRouterAdapter({ options: () => settings(upstream.baseURL), resolveApiKey: async () => key });
  const request = { provider: 'anyrelay', model: 'gpt-6.1-sol', messages: [user()] };
  const truncated = await generate(adapter, request); assert.equal(truncated.assembler.finish.kind, 'error'); assert.equal(truncated.assembler.finish.failure.code, 'TRANSPORT');
  const unknown = await generate(adapter, request); assert.equal(unknown.assembler.finish.kind, 'error'); assert.equal(unknown.assembler.finish.failure.code, 'PI_AI_ERROR');
});
