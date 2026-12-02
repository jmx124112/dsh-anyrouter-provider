import test from 'node:test';
import assert from 'node:assert/strict';
import { sdkSkip, loadWorkspace } from './sdk-loader.js';

// The relay sends every frame and then stops closing the socket; the guard must end the body
// at the terminal frame instead of waiting for EOF.
const workspace = !sdkSkip ? await loadWorkspace(new URL('../lib/adapter.js', import.meta.url)) : {};
const { terminalEventFetch } = workspace;

const encoder = new TextEncoder();
const frame = (type, extra = {}) => `data: ${JSON.stringify({ type, ...extra })}\n\n`;

/** A body that yields the given chunks then stays open forever, like the relay. */
function hangingBody(chunks) {
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(encoder.encode(chunks[index++]));
      else return new Promise(() => {});
    },
  });
}

function sseFetch(chunks, init = {}) {
  return async () => new Response(hangingBody(chunks), {
    status: 200, headers: { 'content-type': 'text/event-stream' },
    ...init,
  });
}

async function drain(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value, { stream: true });
  }
}

const responses = ['"type":"response.completed"', '"type":"response.failed"', '"type":"response.incomplete"'];

test('responses stream ends at the terminal frame instead of hanging', { skip: sdkSkip }, async () => {
  const chunks = [frame('response.created'), frame('response.output_text.delta', { delta: 'O' }),
    frame('response.output_text.delta', { delta: 'K' }), frame('response.completed', { response: {} })];
  const response = await terminalEventFetch(sseFetch(chunks), responses)('https://anyrouter.top/v1/responses', { method: 'POST' });
  const text = await drain(response.body);
  assert.match(text, /response\.completed/);
  assert.match(text, /"delta":"K"/);
  assert.equal(response.status, 200);
});

test('frames are never split across reads', { skip: sdkSkip }, async () => {
  // One frame delivered in three fragments proves framing survives chunk boundaries.
  const whole = frame('response.completed', { response: {} });
  const chunks = [frame('response.created'), whole.slice(0, 7), whole.slice(7, 19), whole.slice(19)];
  const response = await terminalEventFetch(sseFetch(chunks), responses)('https://anyrouter.top/v1/responses');
  const text = await drain(response.body);
  assert.ok(text.endsWith('\n\n'), 'body ends on a frame boundary');
  assert.match(text, /response\.completed/);
});

test('anthropic stream ends at message_stop', { skip: sdkSkip }, async () => {
  const chunks = [frame('message_start'), frame('content_block_delta', { delta: { type: 'text_delta', text: 'OK' } }),
    frame('message_delta', { delta: { stop_reason: 'end_turn' } }), frame('message_stop')];
  const response = await terminalEventFetch(sseFetch(chunks), terminalsOfAnthropic())('https://anyrouter.top/v1/messages');
  const text = await drain(response.body);
  assert.match(text, /message_stop/);
  assert.match(text, /text_delta/);
});

test('a complete stream still ends normally without a terminal frame', { skip: sdkSkip }, async () => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(frame('message_start')));
      controller.close();
    },
  });
  const fetchImpl = async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const response = await terminalEventFetch(fetchImpl, responses)('https://anyrouter.top/v1/responses');
  assert.match(await drain(response.body), /message_start/);
});

test('non-streaming responses pass through untouched', { skip: sdkSkip }, async () => {
  const payload = new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  const response = await terminalEventFetch(async () => payload, responses)('https://anyrouter.top/v1/responses');
  assert.equal(await response.text(), '{"ok":true}');
});

test('error responses are not rewritten', { skip: sdkSkip }, async () => {
  const failed = new Response('{"error":{"code":429}}', { status: 429, headers: { 'content-type': 'text/event-stream' } });
  const response = await terminalEventFetch(async () => failed, responses)('https://anyrouter.top/v1/responses');
  assert.equal(response.status, 429);
  assert.equal(await response.text(), '{"error":{"code":429}}');
});

function terminalsOfAnthropic() {
  return ['"type":"message_stop"'];
}

test('a silent route times out as a resumable TIMEOUT', { skip: sdkSkip }, async () => {
  // Headers never arrive: the guard must not wait on the transport's own multi-minute bound.
  const silent = async (input, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new Error('aborted')), { once: true });
  });
  const fetched = terminalEventFetch(silent, responses);
  await assert.rejects(
    () => fetched('https://anyrouter.test/v1/responses', {}),
    (error) => {
      assert.equal(error.code, 'TIMEOUT');
      assert.match(error.message, /no response headers/);
      return true;
    },
  );
});

test('an answered stream is not affected by the headers guard', { skip: sdkSkip }, async () => {
  const chunks = [frame('response.completed', { response: {} })];
  const response = await terminalEventFetch(sseFetch(chunks), responses)('https://anyrouter.test/v1/responses');
  assert.match(await drain(response.body), /response\.completed/);
});
