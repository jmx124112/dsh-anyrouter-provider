import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile as readFileAsync } from 'node:fs/promises';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';

// Execute the actual adapter and wire code, stubbing only host SDK dependencies.
const modules = new Map();
async function load(url) {
  if (modules.has(url.href)) return modules.get(url.href);
  const module = new vm.SourceTextModule(await readFileAsync(url, 'utf8'), {
    identifier: url.href, initializeImportMeta(meta) { meta.url = url.href; },
  });
  modules.set(url.href, module);
  await module.link(async (specifier, parent) => {
    if (specifier.startsWith('.')) return load(new URL(specifier, parent.identifier));
    const externals = {
      '@deepseek-ai/dsh-llm': {
        LlmAdapter: class {},
        LlmError: class extends Error { constructor(message, code) { super(message); this.code = code; } },
        assertUsableApiKey: (key) => key, resolveRetryPolicy: (policy) => policy,
      },
      '@deepseek-ai/dsh-attachment': { longEdgeDimensions: (width, height) => ({ width, height }) },
      'node:fs': { readFileSync }, 'node:crypto': { randomUUID },
    };
    const exports = externals[specifier];
    if (!exports) throw new Error(`Unexpected external: ${specifier}`);
    const stub = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    });
    await stub.link(() => {});
    return stub;
  });
  return module;
}
const adapterModule = await load(new URL('../lib/adapter.js', import.meta.url));
await adapterModule.evaluate();
const { AnyRouterAdapter } = adapterModule.namespace;
const { buildGeminiBody, geminiEndpoint } = modules.get(new URL('../lib/gemini-wire.js', import.meta.url).href).namespace;
const { translateGemini } = modules.get(new URL('../lib/gemini-translate.js', import.meta.url).href).namespace;
async function consume(events) {
  const chunks = [];
  for await (const chunk of translateGemini(events)) chunks.push(chunk);
  return chunks;
}
const text = (value) => ({ type: 'text', text: value });
const candidate = (parts, finishReason) => ({ candidates: [{ index: 0, content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }] });

for (const [base, expected] of [
  ['https://example.test/v1', '/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse'],
  ['https://example.test', '/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse'],
  ['https://example.test/v1beta/', '/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse'],
  ['https://example.test/proxy/v1?other=1#fragment', '/proxy/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse'],
]) test(`native endpoint: ${base}`, () => {
  assert.equal(geminiEndpoint(base, 'models/gemini-4-neon'), `https://example.test${expected}`);
});

test('native request maps instructions, media, functions and paired parallel results', () => {
  const tool = { name: 'check_status', description: 'Checks status', parameters: {
    type: 'object', properties: { value: { oneOf: [{ type: 'string' }, { type: 'number' }] } }, additionalProperties: false,
  } };
  const body = buildGeminiBody({ model: 'gemini-4-neon', system: 'one shot', tools: [tool], maxTokens: 512, temperature: 0.2, stop: ['END'],
    images: new Map([['image-1', { mediaType: 'image/png', base64: 'YWJj' }]]), messages: [
      { role: 'system', content: [text('system')] }, { role: 'developer', content: [text('developer')] },
      { role: 'user', content: [text('hello'), { type: 'image', attachment: { attachmentId: 'image-1' } }, { type: 'image', attachment: { attachmentId: 'missing' } }] },
      { role: 'assistant', content: [text('checking'), { type: 'tool-call', id: 'a', name: 'check_status', arguments: '{"value":"a"}' }, { type: 'tool-call', id: 'b', name: 'check_status', arguments: '{"value":"b"}' }] },
      { role: 'tool', toolCallId: 'b', content: [text('bad')], isError: true },
      { role: 'tool', toolCallId: 'a', content: [text('healthy')] },
    ] });
  assert.deepEqual(body.systemInstruction, { parts: [{ text: 'one shot\n\nsystem\n\ndeveloper' }] });
  assert.deepEqual(body.tools, [{ functionDeclarations: [{ name: tool.name, description: tool.description, parametersJsonSchema: tool.parameters }] }]);
  assert.deepEqual(body.generationConfig, { maxOutputTokens: 512, temperature: 0.2, stopSequences: ['END'] });
  assert.deepEqual(body.contents.map((item) => item.role), ['user', 'model', 'user']);
  assert.deepEqual(body.contents[0].parts[1], { inlineData: { mimeType: 'image/png', data: 'YWJj' } });
  assert.match(body.contents[0].parts[2].text, /image unavailable/);
  assert.deepEqual(body.contents[2].parts, [
    { functionResponse: { name: 'check_status', id: 'b', response: { error: 'bad' } } },
    { functionResponse: { name: 'check_status', id: 'a', response: { output: 'healthy' } } },
  ]);
  for (const key of ['model', 'messages', 'input', 'instructions', 'stream', 'store', 'reasoning']) assert.equal(body[key], undefined);
});

test('text and thought deltas close once and consume final usage after repeated terminal frames', async () => {
  const chunks = await consume([
    candidate([{ thought: true, text: 'think' }]), candidate([{ text: 'O' }]), candidate([{ text: 'K' }], 'STOP'),
    candidate([{ text: 'K' }], 'STOP'), { usageMetadata: { promptTokenCount: 38, candidatesTokenCount: 2, thoughtsTokenCount: 95, totalTokenCount: 135, cachedContentTokenCount: 8 } },
  ]);
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text), ['O', 'K']);
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block), [{ type: 'reasoning', text: 'think' }, { type: 'text', text: 'OK' }]);
  assert.deepEqual(chunks.find((chunk) => chunk.type === 'usage').usage, { inputTokens: 30, outputTokens: 97, totalTokens: 135, cacheReadTokens: 8, reasoningTokens: 95 });
  assert.equal(chunks.filter((chunk) => chunk.type === 'finish').length, 1);
  assert.equal(chunks.at(-1).reason.kind, 'stop');
});

for (const nativeId of [undefined, 'native-id']) test(`function call/result replay retains signature and native id ${nativeId}`, async () => {
  const part = { functionCall: { name: 'check_status', args: { value: 'test' }, ...(nativeId ? { id: nativeId } : {}) }, thoughtSignature: 'opaque-signature' };
  const chunks = await consume([candidate([part], 'STOP')]);
  const block = chunks.find((chunk) => chunk.type === 'block-end').block;
  assert.equal(block.name, 'check_status');
  assert.equal(block.arguments, '{"value":"test"}');
  assert.ok(block.id);
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls');
  const message = { role: 'assistant', content: [block], source: { kind: 'model', model: 'gemini-4-neon', replayState: chunks.at(-1).replayState } };
  const body = buildGeminiBody({ model: 'gemini-4-neon', messages: [message, { role: 'tool', toolCallId: block.id, content: [text('healthy')] }] });
  assert.deepEqual(body.contents[0].parts, [part]);
  assert.deepEqual(body.contents[1].parts, [{ functionResponse: { name: 'check_status', ...(nativeId ? { id: nativeId } : {}), response: { output: 'healthy' } } }]);
});

test('replay preserves separate signed reasoning and text parts', async () => {
  const parts = [{ thought: true, text: 'reason', thoughtSignature: 'reason-signature' }, { text: 'answer', thoughtSignature: 'answer-signature' }];
  const chunks = await consume([candidate(parts, 'STOP')]);
  const body = buildGeminiBody({ model: 'gemini-4-neon', messages: [{ role: 'assistant', content: chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block), source: { model: 'gemini-4-neon', replayState: chunks.at(-1).replayState } }] });
  assert.deepEqual(body.contents[0].parts, parts);
});

test('multiple same-name calls get distinct local IDs and ignore alternate candidates', async () => {
  const first = candidate([{ functionCall: { name: 'check', args: { value: 1 } } }, { functionCall: { name: 'check', args: { value: 2 } } }], 'STOP');
  first.candidates.push({ index: 1, content: { parts: [{ text: 'not selected' }] }, finishReason: 'STOP' });
  const chunks = await consume([first]);
  const blocks = chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block);
  assert.equal(blocks.length, 2);
  assert.notEqual(blocks[0].id, blocks[1].id);
});

test('max tokens takes precedence over tool dispatch', async () => {
  const chunks = await consume([candidate([{ functionCall: { name: 'check', args: {} } }], 'MAX_TOKENS')]);
  assert.equal(chunks.at(-1).reason.kind, 'max-tokens');
});

for (const [events, code] of [
  [[candidate([{ text: 'partial' }])], 'STREAM_CLOSED'], [[candidate([], 'STOP')], 'EMPTY_RESPONSE'],
  [[{ error: { status: 'RESOURCE_EXHAUSTED', message: 'quota' } }], 'RATE_LIMIT'],
  [[{ error: { status: 'PERMISSION_DENIED', message: 'capacity' } }], 'AUTH'],
  [[{ error: { status: 'INVALID_ARGUMENT', message: 'capacity' } }], 'INVALID_REQUEST'],
  [[{ error: { status: 'UNAVAILABLE', message: 'capacity' } }], 'SERVER'],
  [[{ promptFeedback: { blockReason: 'SAFETY' } }], 'PROVIDER'],
  [[candidate([{ text: 'partial' }], 'SAFETY')], 'PROVIDER'],
  [[candidate([{ inlineData: { mimeType: 'image/png', data: 'abc' } }], 'STOP')], 'PROVIDER'],
  [[candidate([{ functionCall: { name: 'check', args: [] } }], 'STOP')], 'PROVIDER'],
  [[candidate([null], 'STOP')], 'PROVIDER'], [[{ candidates: [null] }], 'PROVIDER'],
]) test(`explicit Gemini error ${code}: ${JSON.stringify(events).slice(0, 60)}`, async () => {
  await assert.rejects(consume(events), (error) => error.code === code);
});

test('malformed history and unsupported request blocks fail explicitly', () => {
  for (const messages of [
    [{ role: 'tool', toolCallId: 'missing', content: [text('result')] }],
    [{ role: 'assistant', content: [{ type: 'tool-call', id: 'a', name: 'check', arguments: '{broken' }] }],
    [{ role: 'assistant', content: [{ type: 'tool-call', id: 'a', name: 'check', arguments: '[]' }] }],
    [{ role: 'user', content: [{ type: 'audio' }] }],
  ]) assert.throws(() => buildGeminiBody({ messages }), (error) => error.code === 'INVALID_REQUEST');
});

test('adapter uses native Gemini HTTP headers and SSE, never Responses fallback', async (t) => {
  const requests = [];
  const server = createServer(async (request, response) => {
    let raw = '';
    for await (const bytes of request) raw += bytes;
    requests.push({ url: request.url, headers: request.headers, body: JSON.parse(raw) });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end([candidate([{ text: 'OK' }], 'STOP'), { usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 } }].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); });
  const settings = { baseURL: `http://127.0.0.1:${server.address().port}/v1`, requestTimeoutMs: 10000, codexMode: false, models: [{ id: 'gemini-4-neon', protocol: 'gemini' }] };
  const adapter = new AnyRouterAdapter({ options: () => settings, resolveApiKey: async () => 'synthetic-gemini-key' });
  const chunks = [];
  for await (const chunk of adapter.stream({ model: 'gemini-4-neon', messages: [{ role: 'user', content: [text('ping')] }] })) chunks.push(chunk);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse');
  assert.equal(requests[0].headers['x-goog-api-key'], 'synthetic-gemini-key');
  assert.equal(requests[0].headers.authorization, undefined);
  assert.equal(requests[0].headers['x-api-key'], undefined);
  assert.deepEqual(requests[0].body, { contents: [{ role: 'user', parts: [{ text: 'ping' }] }] });
  assert.equal(chunks.at(-1).reason.kind, 'stop');
  settings.models[0].protocol = 'gemini-typo';
  await assert.rejects(async () => { for await (const chunk of adapter.stream({ model: 'gemini-4-neon', messages: [] })) void chunk; }, (error) => error.code === 'INVALID_REQUEST');
  assert.equal(requests.length, 1);
});

test('empty placeholder and pre-content signature preserve replay', async () => {
  const chunks = await consume([candidate([{}, {thoughtSignature:'signed',thought:true}]), candidate([{text:'OK'}, {}], 'STOP')]);
  assert.equal(chunks.find(x=>x.type==='text-delta').text,'OK');
  const finish=chunks.find(x=>x.type==='finish');
  assert.equal(finish.replayState.blocks[0].parts[0].thoughtSignature,'signed');
});
