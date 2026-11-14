import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// Stub only the external error class; execute the actual translator modules.
const context = vm.createContext({});
const modules = new Map();
async function load(url) {
  if (modules.has(url.href)) return modules.get(url.href);
  const module = new vm.SourceTextModule(await readFile(url, 'utf8'), { context, identifier: url.href });
  modules.set(url.href, module);
  await module.link(async (specifier, parent) => {
    if (specifier === '@deepseek-ai/dsh-llm') {
      return new vm.SourceTextModule('export class LlmError extends Error { constructor(message, code) { super(message); this.code = code; } }', { context });
    }
    return load(new URL(specifier, parent.identifier));
  });
  return module;
}
const responses = await load(new URL('../lib/translate.js', import.meta.url));
await responses.evaluate();
const anthropic = await load(new URL('../lib/anthropic-translate.js', import.meta.url));
await anthropic.evaluate();
const translators = [responses.namespace.translateResponses, anthropic.namespace.translateAnthropic];
async function consume(translate, events) {
  const chunks = [];
  for await (const chunk of translate(events)) chunks.push(chunk);
  return chunks;
}
const cases = [
  ['mysterious failure', 'PROVIDER'], ['request exceeded something', 'PROVIDER'],
  ['channel configuration mismatch', 'PROVIDER'], ['达到上限', 'PROVIDER'],
  ['authentication_error capacity overloaded', 'AUTH'], ['invalid_api_key', 'AUTH'],
  ['鉴权失败，渠道繁忙', 'AUTH'], ['403 forbidden', 'AUTH'],
  ['invalid_request_error capacity exceeded', 'INVALID_REQUEST'],
  ['context_length_exceeded', 'INVALID_REQUEST'], ['maximum context length exceeded', 'INVALID_REQUEST'],
  ['上下文长度超出上限', 'INVALID_REQUEST'], ['unsupported model unavailable', 'INVALID_REQUEST'],
  ['rate_limit_error', 'RATE_LIMIT'], ['too many requests', 'RATE_LIMIT'],
  ['429', 'RATE_LIMIT'], ['请求过快，稍后重试', 'RATE_LIMIT'], ['配额不足', 'RATE_LIMIT'],
  ['capacity exhausted', 'SERVER'], ['overloaded_error', 'SERVER'],
  ['server_error', 'SERVER'], ['503 unavailable', 'SERVER'], ['区域负载饱和', 'SERVER'],
  ['渠道已耗尽', 'SERVER'], ['服务繁忙', 'SERVER'],
];
for (const [message, code] of cases) {
  test(`both protocols: ${message} -> ${code}`, async () => {
    for (const translate of translators) {
      await assert.rejects(consume(translate, [{ type: 'error', error: { message } }]), (error) => error.code === code);
    }
  });
}
for (const [metadata, code] of [['authentication_error', 'AUTH'], ['invalid_request_error', 'INVALID_REQUEST'], ['context_length_exceeded', 'INVALID_REQUEST']]) {
  test(`structured ${metadata} precedes capacity prose`, async () => {
    for (const translate of translators) {
      await assert.rejects(consume(translate, [{ type: 'error', error: { type: metadata, message: 'capacity overloaded' } }]), (error) => error.code === code);
    }
    await assert.rejects(consume(translators[0], [{ type: 'response.failed', response: { status: 'failed', error: { code: metadata, message: 'capacity overloaded' } } }]), (error) => error.code === code);
  });
}
for (const response of [{}, { status: 'failed' }, { status: 'failed', error: {} }, { status: 'failed', error: { message: '  ' } }]) {
  test(`empty response.failed: ${JSON.stringify(response)}`, async () => {
    await assert.rejects(consume(translators[0], [{ type: 'response.failed', response }]), (error) => error.code === 'SERVER');
  });
}
test('failed unknown evidence stays PROVIDER', async () => {
  await assert.rejects(consume(translators[0], [{ type: 'response.failed', response: { status: 'failed', error: { code: 'mystery' } } }]), (error) => error.code === 'PROVIDER' && error.message.includes('code=mystery'));
});
test('capacity metadata does not hide explicit permanent prose', async () => {
  for (const translate of translators) {
    await assert.rejects(consume(translate, [{ type: 'error', error: { type: 'overloaded_error', message: 'invalid request' } }]), (error) => error.code === 'INVALID_REQUEST');
  }
});
test('top-level codes and code-only errors are classified', async () => {
  for (const translate of translators) {
    await assert.rejects(consume(translate, [{ type: 'error', code: 'rate_limit_error' }]), (error) => error.code === 'RATE_LIMIT');
  }
});
test('normal terminal streams still emit content and finish', async () => {
  const events = [
    [{ type: 'response.output_item.added', item: { id: 'a', type: 'message' } }, { type: 'response.output_text.delta', item_id: 'a', delta: 'hello' }, { type: 'response.completed' }],
    [{ type: 'content_block_start', index: 0, content_block: { type: 'text' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'hello' } }, { type: 'message_stop' }],
  ];
  for (const [i, translate] of translators.entries()) {
    const chunks = await consume(translate, events[i]);
    assert.equal(chunks.at(-1).type, 'finish');
    assert.equal(chunks.filter((chunk) => chunk.type === 'block-end').length, 1);
    assert.equal(chunks.find((chunk) => chunk.type === 'text-delta').text, 'hello');
  }
});
