import test from 'node:test';
import assert from 'node:assert/strict';
import { sdkSkip, sdkImport, loadWorkspace } from './sdk-loader.js';

// Exercise the real fetch rewriter, then prove the real Google SDK stream parser
// accepts the single-frame SSE it produces.
const workspace = !sdkSkip ? await loadWorkspace(new URL('../lib/adapter.js', import.meta.url)) : {};
const { geminiNonStreamFetch } = workspace;

function recordingFetch(reply) {
  const calls = [];
  const impl = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    calls.push({ url, method: init?.method, body: init?.body, headers: init?.headers });
    return reply(url, init);
  };
  return { calls, impl };
}
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

test('gemini fetch rewrites the doubled version path and drops the SSE alt', { skip: sdkSkip }, async () => {
  const { calls, impl } = recordingFetch(() => jsonResponse({ candidates: [] }));
  const wrapped = geminiNonStreamFetch(impl);
  await wrapped('https://anyrouter.top/v1beta/v1/models/gemini-4-neon:streamGenerateContent?alt=sse&key=k', { method: 'POST' });
  assert.equal(calls.length, 1);
  const sent = new URL(calls[0].url);
  assert.equal(sent.pathname, '/v1beta/models/gemini-4-neon:generateContent');
  assert.equal(sent.searchParams.has('alt'), false);
  assert.equal(sent.searchParams.get('key'), 'k');
  assert.equal(calls[0].method, 'POST');
});

test('gemini fetch normalizes a bare /v1/models path too', { skip: sdkSkip }, async () => {
  const { calls, impl } = recordingFetch(() => jsonResponse({ candidates: [] }));
  await geminiNonStreamFetch(impl)('https://anyrouter.top/v1/models/gemini-4-neon:streamGenerateContent?alt=sse');
  assert.equal(new URL(calls[0].url).pathname, '/v1beta/models/gemini-4-neon:generateContent');
});

test('gemini fetch leaves non-generate-content traffic untouched', { skip: sdkSkip }, async () => {
  const { calls, impl } = recordingFetch(() => jsonResponse({ ok: true }));
  const wrapped = geminiNonStreamFetch(impl);
  await wrapped('https://anyrouter.top/v1/responses', { method: 'POST' });
  await wrapped('https://anyrouter.top/v1beta/v1/models/gemini-4-neon:countTokens');
  assert.deepEqual(calls.map((call) => call.url), [
    'https://anyrouter.top/v1/responses',
    'https://anyrouter.top/v1beta/v1/models/gemini-4-neon:countTokens',
  ]);
});

test('gemini fetch returns the finished body as exactly one SSE frame', { skip: sdkSkip }, async () => {
  const payload = { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP' }] };
  const wrapped = geminiNonStreamFetch(recordingFetch(() => jsonResponse(payload)).impl);
  const response = await wrapped('https://anyrouter.top/v1/models/x:streamGenerateContent?alt=sse');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const text = await response.text();
  const frames = text.split('\n\n').filter((frame) => frame.trim().length > 0);
  assert.equal(frames.length, 1);
  assert.deepEqual(JSON.parse(frames[0].replace(/^data: /, '')), payload);
});

test('gemini fetch surfaces upstream failures and refuses an empty body', { skip: sdkSkip }, async () => {
  const failing = geminiNonStreamFetch(recordingFetch(() => new Response('{"error":{"code":429}}', { status: 429 })).impl);
  assert.equal((await failing('https://anyrouter.top/v1/models/x:streamGenerateContent?alt=sse')).status, 429);

  const empty = geminiNonStreamFetch(recordingFetch(() => new Response('   ', { status: 200 })).impl);
  assert.equal((await empty('https://anyrouter.top/v1/models/x:streamGenerateContent?alt=sse')).status, 502);
});

test('real Google SDK parses the non-streamed frame into a finished message', { skip: sdkSkip }, async () => {
  const payload = {
    candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'OK' }] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 2, totalTokenCount: 11 },
  };
  const { calls, impl } = recordingFetch(() => jsonResponse(payload));
  const provider = (await sdkImport('@earendil-works/pi-ai/providers/google')).googleProvider();
  const model = {
    id: 'gemini-4-neon', name: 'gemini-4-neon', api: 'google-generative-ai', provider: 'anyrelay',
    baseUrl: 'https://anyrouter.top/v1beta', input: ['text'], reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  const context = {
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply exactly OK.' }] }],
  };
  const stream = provider.streamSimple(model, context, { apiKey: 'synthetic', fetch: geminiNonStreamFetch(impl) });
  let text = '';
  let finished;
  for await (const event of stream) {
    if (event.type === 'text_delta') text += event.delta;
    if (event.type === 'done') finished = event;
    if (event.type === 'error') throw new Error(event.error?.errorMessage ?? 'stream error');
  }
  assert.equal(calls.length, 1, 'one non-streamed HTTP call');
  assert.equal(new URL(calls[0].url).pathname, '/v1beta/models/gemini-4-neon:generateContent');
  assert.equal(text, 'OK');
  assert.equal(finished.reason, 'stop');
  assert.equal(finished.message.usage.input, 9);
  assert.equal(finished.message.usage.output, 2);
});
