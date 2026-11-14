import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSSE } from '../lib/sse.js';
async function parse(text, size = 1) {
  const bytes = new TextEncoder().encode(text);
  const stream = new ReadableStream({ start(c) {
    for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
    c.close();
  } });
  const events = [];
  for await (const e of parseSSE(stream)) events.push(e);
  return events;
}
for (const newline of ['\n', '\r\n', '\r']) {
  test(`SSE accepts ${JSON.stringify(newline)} and split UTF-8`, async () => {
    assert.deepEqual(await parse(`: heartbeat${newline}event: response.completed${newline}data: {"text":"中文"}${newline}${newline}data: [DONE]${newline}${newline}`), [{text:'中文',type:'response.completed'}]);
  });
}
test('flushes final unterminated frame', async () => {
  assert.deepEqual(await parse('data: {"type":"last"}'), [{type:'last'}]);
});
test('multiline JSON and explicit type override', async () => {
  assert.deepEqual(await parse('event: wrong\ndata: {\ndata: "type":"correct"}\n\n'), [{type:'correct'}]);
});
test('ignores non-JSON heartbeats', async () => {
  assert.deepEqual(await parse('data: ping\n\ndata: {"ok":true}\n\n'), [{ok:true}]);
});
