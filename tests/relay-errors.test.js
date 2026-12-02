import test from 'node:test';
import assert from 'node:assert/strict';
import { sdkSkip, loadWorkspace } from './sdk-loader.js';

// Deterministic relay rejections must not surface as a credential problem, and must not retry.
const workspace = !sdkSkip ? await loadWorkspace(new URL('../lib/adapter.js', import.meta.url)) : {};
const { clarifyRelayErrors } = workspace;

async function collect(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

test('passes ordinary chunks straight through', { skip: sdkSkip }, async () => {
  async function* inner() { yield { type: 'text-delta', text: 'OK' }; }
  assert.deepEqual(await collect(clarifyRelayErrors(inner())), [{ type: 'text-delta', text: 'OK' }]);
});

test('missing thought_signature becomes a non-retryable provider failure', { skip: sdkSkip }, async () => {
  async function* inner() {
    yield { type: 'text-delta', text: 'partial' };
    const error = new Error('Upstream HTTP 400: Function call is missing a thought_signature in functionCall parts');
    error.code = 'AUTH';
    throw error;
  }
  await assert.rejects(collect(clarifyRelayErrors(inner())), (error) => {
    assert.equal(error.code, 'PROVIDER');
    assert.match(error.message, /rejected this request/);
    assert.match(error.message, /thought_signature/);
    return true;
  });
});

test('a model the project cannot reach is reclassified too', { skip: sdkSkip }, async () => {
  async function* inner() {
    throw new Error('publisher model was not found or your project does not have access to it');
  }
  await assert.rejects(collect(clarifyRelayErrors(inner())), (error) => error.code === 'PROVIDER');
});

test('a missing upstream channel stays retryable', { skip: sdkSkip }, async () => {
  async function* inner() {
    const error = new Error('Upstream HTTP 500: {"error":{"message":"分组 aistudio 下模型 gemini-4-neon 的可用渠道不存在（retry）","code":"get_channel_failed"}}');
    error.code = 'AUTH';
    throw error;
  }
  await assert.rejects(collect(clarifyRelayErrors(inner())), (error) => {
    // SERVER is in retryableCodes, so flapping channels get another attempt.
    assert.equal(error.code, 'SERVER');
    assert.match(error.message, /no live channel/);
    return true;
  });
});

test('unrelated failures keep their own code and message', { skip: sdkSkip }, async () => {
  async function* inner() {
    const error = new Error('rate limited');
    error.code = 'RATE_LIMIT';
    throw error;
  }
  await assert.rejects(collect(clarifyRelayErrors(inner())), (error) => {
    assert.equal(error.code, 'RATE_LIMIT');
    assert.equal(error.message, 'rate limited');
    return true;
  });
});
