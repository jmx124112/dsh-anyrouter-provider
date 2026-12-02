import test from 'node:test';
import assert from 'node:assert/strict';
import { sdkSkip, sdkImport, loadWorkspace } from './sdk-loader.js';

// dsh retries one frozen prepared call, so a route that died mid-flight keeps failing. Resuming
// inside the adapter opens a new dispatch with a follow-up turn, which is what a human does.
const workspace = !sdkSkip ? await loadWorkspace(new URL('../lib/adapter.js', import.meta.url)) : {};
const llm = !sdkSkip ? await sdkImport('@deepseek-ai/dsh-llm') : {};
const { autoResume, RESUMABLE_CODES } = workspace;

function fakeAdapter(responses, seen) {
  return {
    snapshot() {
      return {
        delegate: {
          async *stream(options) {
            seen.push(options.messages.length);
            const next = responses.shift();
            if (next instanceof Error) throw next;
            yield { type: 'text-delta', text: next };
          },
        },
      };
    },
    requestOptions: (options) => options,
  };
}

const user = () => llm.createUserMessage({ content: [{ type: 'text', text: 'start' }], source: { kind: 'human' } });
const collect = async (stream) => {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
};
const failure = (code) => Object.assign(new Error(`route failed: ${code}`), { code });
const dispatcher = (adapter) => (request) => {
  const snapshot = adapter.snapshot();
  return snapshot.delegate.stream(adapter.requestOptions(request));
};

test('a dead route resumes with a follow-up turn', { skip: sdkSkip }, async () => {
  const seen = [];
  const adapter = fakeAdapter([failure('SERVER'), 'OK'], seen);
  const chunks = await collect(autoResume(dispatcher(adapter), { model: 'm', messages: [user()] }, { delayMs: 0 }));
  assert.deepEqual(chunks, [{ type: 'text-delta', text: 'OK' }]);
  assert.deepEqual(seen, [1, 2], 'the retry carries one extra turn');
});

test('every resumable relay code triggers a resume', { skip: sdkSkip }, async () => {
  assert.deepEqual(RESUMABLE_CODES, ['SERVER', 'RATE_LIMIT', 'TRANSPORT', 'TIMEOUT', 'STREAM_CLOSED', 'EMPTY_RESPONSE']);
  for (const code of RESUMABLE_CODES) {
    const seen = [];
    const chunks = await collect(autoResume(dispatcher(fakeAdapter([failure(code), 'OK'], seen)), { model: 'm', messages: [user()] }, { delayMs: 0 }));
    assert.equal(chunks[0].text, 'OK', `${code} resumes`);
  }
});

test('a permanent defect is not resumed', { skip: sdkSkip }, async () => {
  const seen = [];
  const adapter = fakeAdapter([failure('PROVIDER'), 'never'], seen);
  await assert.rejects(collect(autoResume(dispatcher(adapter), { model: 'm', messages: [user()] }, { delayMs: 0 })), /PROVIDER/);
  assert.deepEqual(seen, [1], 'no extra turn is added');
});

test('a failure after visible output is not resumed', { skip: sdkSkip }, async () => {
  const seen = [];
  const adapter = {
    snapshot: () => ({
      delegate: {
        async *stream() {
          seen.push(1);
          yield { type: 'text-delta', text: 'partial' };
          throw failure('SERVER');
        },
      },
    }),
    requestOptions: (options) => options,
  };
  const chunks = [];
  await assert.rejects(async () => { for await (const chunk of autoResume(dispatcher(adapter), { model: 'm', messages: [user()] }, { delayMs: 0 })) chunks.push(chunk); }, /SERVER/);
  assert.equal(chunks.length, 1, 'the partial turn survives');
  assert.equal(seen.length, 1, 'no duplicate content is produced');
});

test('the attempt budget is honoured', { skip: sdkSkip }, async () => {
  const seen = [];
  const adapter = fakeAdapter([failure('SERVER'), failure('SERVER'), failure('SERVER'), 'late'], seen);
  await assert.rejects(collect(autoResume(dispatcher(adapter), { model: 'm', messages: [user()] }, { delayMs: 0, attempts: 2 })), /SERVER/);
  assert.equal(seen.length, 3, 'initial attempt plus two resumes');
});

test('a vanished channel is left to the host backoff, not fast-resumed', { skip: sdkSkip }, async () => {
  const seen = [];
  const gap = Object.assign(new Error('AnyRouter has no live channel for this model: 分组 aistudio 下模型 gemini-4-neon 的可用渠道不存在'), { code: 'SERVER' });
  const adapter = fakeAdapter([gap, 'never'], seen);
  await assert.rejects(collect(autoResume(dispatcher(adapter), { model: 'm', messages: [user()] }, { delayMs: 0 })), /no live channel/);
  assert.equal(seen.length, 1, 'no immediate redial is added');
});

// The seam reports failures as terminal finish chunks. A resume path that only catches throws
// would never fire, which is exactly what a real session showed.
function chunkAdapter(failures, texts, seen) {
  return {
    snapshot: () => ({
      delegate: {
        async *stream(options) {
          seen.push(options.messages.length);
          const failure = failures.shift();
          if (failure !== undefined) {
            yield { type: 'finish', reason: { kind: 'error', failure } };
            return;
          }
          yield { type: 'text-delta', text: texts.shift() ?? '' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      },
    }),
    requestOptions: (options) => options,
  };
}

test('a finish-chunk failure resumes like a thrown one', { skip: sdkSkip }, async () => {
  const seen = [];
  const adapter = chunkAdapter([{ code: 'SERVER', message: 'relay hiccup' }], ['OK'], seen);
  const chunks = [];
  for await (const chunk of autoResume(dispatcher(adapter), { model: 'm', messages: [user()] }, { delayMs: 0 })) chunks.push(chunk);
  assert.deepEqual(seen, [1, 2], 'the failing attempt is replayed with an extra turn');
  assert.equal(chunks.at(-1).reason.kind, 'stop');
  assert.ok(chunks.some((chunk) => chunk.text === 'OK'));
});

test('an unresumable finish-chunk failure is passed to the consumer intact', { skip: sdkSkip }, async () => {
  const seen = [];
  const adapter = chunkAdapter([{ code: 'PROVIDER', message: 'thought_signature missing' }], [], seen);
  const chunks = [];
  for await (const chunk of autoResume(dispatcher(adapter), { model: 'm', messages: [user()] }, { delayMs: 0 })) chunks.push(chunk);
  assert.equal(chunks.at(-1).reason.kind, 'error');
  assert.equal(chunks.at(-1).reason.failure.code, 'PROVIDER');
  assert.deepEqual(seen, [1], 'no extra turn');
});
