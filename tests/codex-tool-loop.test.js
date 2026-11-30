import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { sdkImport } from './sdk-loader.js';

// This optional integration uses an installed dsh SDK, never the user's running
// server, credentials, configuration, or session history. DSH_SDK_ROOT can name
// a nonstandard installation of @deepseek-ai/dsh.
const packageNames = [
  'cordis', 'dsh-session-projection', 'dsh-session', 'dsh-agent',
  'dsh-system-prompt', 'dsh-llm', 'dsh-tools', 'dsh-tool-executor-native',
  'dsh-fs-local', 'dsh-working-directory', 'dsh-fs-observation-policy',
  'dsh-tool-fs', 'dsh-subprocess-local', 'dsh-bash-local', 'dsh-shell-env',
  'dsh-tool-bash', 'dsh-agent-loop',
];
let sdkRequire;
for (const anchor of [
  new URL('../package.json', import.meta.url),
  ...(process.env.DSH_SDK_ROOT ? [join(process.env.DSH_SDK_ROOT, 'package.json')] : []),
  '/usr/local/lib/node_modules/@deepseek-ai/dsh/package.json',
  '/usr/lib/node_modules/@deepseek-ai/dsh/package.json',
]) {
  const candidate = createRequire(anchor);
  try {
    for (const name of packageNames) candidate.resolve(`@deepseek-ai/${name}`);
    sdkRequire = candidate;
    break;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
}
const skip = !sdkRequire
  ? 'Install dsh or set DSH_SDK_ROOT to run the offline integration.'
  : process.platform === 'win32' ? 'The native bash integration requires Unix.' : false;
const sdk = new Map();
if (!skip) {
  for (const name of packageNames) {
    sdk.set(name, await import(pathToFileURL(sdkRequire.resolve(`@deepseek-ai/${name}`)).href));
  }
}
let ptcSkip = skip;
if (!ptcSkip) {
  try {
    for (const name of ['dsh-sandbox-local', 'dsh-sandbox-policy', 'dsh-ptc-runtime-node', 'dsh-tool-executor-ptc']) {
      sdk.set(name, await import(pathToFileURL(sdkRequire.resolve(`@deepseek-ai/${name}`)).href));
    }
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    ptcSkip = 'The installed dsh SDK does not include its Node PTC runtime.';
  }
}

function cleanupScope(t) {
  const disposers = [];
  t.after(async () => {
    const errors = [];
    for (const dispose of disposers.reverse()) {
      try { await dispose(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Offline test cleanup failed.');
  });
  return { after: (dispose) => disposers.push(dispose) };
}

// Load the workspace adapter with the real external SDK. Using the current VM
// context preserves dsh's plain-JSON contracts across the module boundary. Any
// failure diagnostics are redirected to the private test directory as well.
async function loadAdapter(directory) {
  const modules = new Map();
  async function external(specifier) {
    if (modules.has(specifier)) return modules.get(specifier);
    const exports = specifier === 'node:os'
      ? { ...await import(specifier), homedir: () => directory }
      : specifier.startsWith('node:') ? await import(specifier) : await sdkImport(specifier);
    const module = new vm.SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    });
    modules.set(specifier, module);
    await module.link(() => {});
    return module;
  }
  async function load(url) {
    if (modules.has(url.href)) return modules.get(url.href);
    const module = new vm.SourceTextModule(await readFile(url, 'utf8'), {
      identifier: url.href,
      initializeImportMeta(meta) { meta.url = url.href; },
      async importModuleDynamically(specifier, parent) {
        const dependency = specifier.startsWith('.')
          ? await load(new URL(specifier, parent.identifier)) : await external(specifier);
        await dependency.evaluate();
        return dependency;
      },
    });
    modules.set(url.href, module);
    await module.link((specifier, parent) => specifier.startsWith('.')
      ? load(new URL(specifier, parent.identifier)) : external(specifier));
    return module;
  }
  const module = await load(new URL('../lib/adapter.js', import.meta.url));
  await module.evaluate();
  return module.namespace.AnyRouterAdapter;
}

function responseEvents(calls, text = '') {
  const events = [];
  const output = [];
  for (const [index, call] of calls.entries()) {
    const args = JSON.stringify(call.arguments);
    const item = {
      id: `item_${call.id}`, type: 'function_call', call_id: call.id,
      name: call.name, arguments: args,
    };
    output.push(item);
    events.push({ type: 'response.output_item.added', output_index: index, item });
    const split = Math.ceil(args.length / 2);
    for (const delta of [args.slice(0, split), args.slice(split)]) {
      events.push({ type: 'response.function_call_arguments.delta', output_index: index, item_id: item.id, delta });
    }
    events.push({ type: 'response.output_item.done', output_index: index, item });
  }
  if (text) {
    const index = calls.length;
    const item = { id: 'message-final', type: 'message', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] };
    output.push(item);
    events.push({ type: 'response.output_item.added', output_index: index, item: { ...item, content: [] } });
    events.push({ type: 'response.content_part.added', output_index: index, content_index: 0, item_id: item.id, part: { type: 'output_text', text: '', annotations: [] } });
    events.push({ type: 'response.output_text.delta', output_index: index, content_index: 0, item_id: item.id, delta: text });
    events.push({ type: 'response.output_item.done', output_index: index, item });
  }
  events.push({ type: 'response.completed', response: {
    status: 'completed', output, usage: { input_tokens: 20, output_tokens: 10 },
  } });
  return events;
}

function recoveredResponseEvents(call, completion) {
  const args = JSON.stringify(call.arguments);
  const item = {
    id: `item_${call.id}`, type: 'function_call', call_id: call.id,
    name: call.name, arguments: args,
  };
  const events = [
    { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
    { type: 'response.function_call_arguments.delta', output_index: 0, item_id: item.id,
      delta: args.slice(0, Math.ceil(args.length / 2)) },
  ];
  if (completion === 'arguments.done') {
    events.push({ type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: args });
  } else if (completion === 'output_item.done') {
    events.push({ type: 'response.output_item.done', output_index: 0, item });
  }
  events.push({ type: 'response.completed', response: {
    status: 'completed', ...(completion === 'terminal output' ? { output: [item] } : {}),
    usage: { input_tokens: 20, output_tokens: 10 },
  } });
  return events;
}

function anthropicEvents(calls, text = '') {
  const events = [{ type: 'message_start', message: { usage: { input_tokens: 20, output_tokens: 0 } } }];
  let index = 0;
  if (text) {
    events.push({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
    events.push({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
    events.push({ type: 'content_block_stop', index });
    index += 1;
  }
  for (const call of calls) {
    const args = JSON.stringify(call.arguments);
    const split = Math.ceil(args.length / 2);
    events.push({ type: 'content_block_start', index,
      content_block: { type: 'tool_use', id: call.id, name: call.name, input: {} } });
    for (const partial_json of [args.slice(0, split), args.slice(split)]) {
      events.push({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json } });
    }
    events.push({ type: 'content_block_stop', index });
    index += 1;
  }
  events.push({ type: 'message_delta', delta: { stop_reason: calls.length ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 10 } });
  events.push({ type: 'message_stop' });
  return events;
}

async function fakeUpstream(t, responses) {
  const requests = [];
  const failures = [];
  const server = createServer(async (request, response) => {
    try {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      requests.push({ url: request.url, method: request.method,
        authorization: request.headers.authorization, anthropicApiKey: request.headers['x-api-key'], googleApiKey: request.headers['x-goog-api-key'], body: JSON.parse(raw) });
      const events = responses[requests.length - 1] ?? responseEvents([], 'Unexpected extra request.');
      if (request.url.includes(':generateContent')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(events));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(events.map((event) => `${event.type ? `event: ${event.type}\n` : ''}data: ${JSON.stringify(event)}\n\n`).join(''));
    } catch (error) {
      failures.push(error);
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(responseEvents([], 'Test upstream failed.').map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });
  return { requests, failures, baseURL: `http://127.0.0.1:${server.address().port}/v1` };
}

function settings(baseURL, codexMode) {
  return {
    baseURL, codexMode, models: [{ id: 'offline-gpt', protocol: 'responses' }],
    defaultContextWindow: 128000, requestTimeoutMs: 10000,
    apiKeyEnv: 'OFFLINE_TEST_KEY', retry: { mode: 'normal', maxRetries: 0 },
  };
}
const syntheticKey = 'sk-offline-tool-loop-test';
const hostPolicy = 'Host policy: never write blocked.txt; all work belongs to this temporary workspace.';
const toolResult = (request, id) => request.body.input.find((item) => item.type === 'function_call_output' && item.call_id === id);

async function mountRuntime(t, directory, mode = 'native') {
  const ctx = new (sdk.get('cordis').Context)();
  t.after(() => ctx.fiber.dispose());
  for (const [name, config] of [
    ['dsh-session-projection', {}], ['dsh-session', {}], ['dsh-agent', {}],
    ['dsh-system-prompt', { includeHarnessIdentity: false }], ['dsh-llm', {}],
    ['dsh-tools', {}],
    ['dsh-fs-local', { cwd: directory }],
    ['dsh-working-directory', { defaultDirectory: directory }],
    ['dsh-fs-observation-policy', {}], ['dsh-tool-fs', { readImage: false }],
    ['dsh-subprocess-local', {}], ['dsh-bash-local', { cwd: directory }],
    ['dsh-shell-env', { dshHome: directory }],
    ['dsh-tool-bash', { enableRunInBackground: false, promoteOnTimeout: false }],
    ...(mode === 'ptc' ? [
      ['dsh-sandbox-local', {}],
      ['dsh-sandbox-policy', { mode: 'danger-full-access', workspaceRoot: directory }],
      ['dsh-ptc-runtime-node', { executionMode: 'per-call', timeoutMs: 10000, maxTimeoutMs: 10000 }],
      ['dsh-tool-executor-ptc', { maxParallelSubCalls: 1 }],
    ] : [['dsh-tool-executor-native', {}]]),
    ['dsh-agent-loop', {}],
  ]) {
    const module = sdk.get(name);
    await ctx.plugin(module.default ?? module, config);
  }
  ctx.systemPrompt.section({ name: 'test:host-policy', order: 0, text: hostPolicy });
  ctx.tools.guard((execution) => execution.name === 'write' && execution.arguments.file_path === 'blocked.txt'
    ? 'Host policy denied writing blocked.txt.' : undefined);
  return ctx;
}

async function nativeConversation(resources, directory, upstream, protocol = 'responses') {
  const Adapter = await loadAdapter(directory);
  const ctx = await mountRuntime(resources, directory);
  const model = protocol === 'anthropic' ? 'offline-claude' : protocol === 'gemini' ? 'offline-gemini' : 'offline-gpt';
  ctx.llm.registerAdapter(['anyrelay'], new Adapter({
    options: () => ({ ...settings(upstream.baseURL, true), models: [{ id: model, protocol }] }),
    resolveApiKey: async () => syntheticKey,
  }));
  const errors = [];
  const results = [];
  const frames = [];
  ctx.on('agent/error', ({ error }) => errors.push(error));
  ctx.on('tools/result', (execution, result) => {
    results.push({ callId: execution.callId, name: execution.name, arguments: execution.arguments, result });
  });
  ctx.on('agent/assistant-stream', ({ frame }) => frames.push(frame));
  const handle = await ctx.agents.create({
    sessionId: `offline-${protocol}-regression`, meta: { cwd: directory },
    agentOptions: { provider: 'anyrelay', model },
  });
  resources.after(() => handle.dispose());
  return {
    ctx, handle, errors, results, frames,
    async followup(text) {
      handle.agent.followup(sdk.get('dsh-llm').createUserMessage({
        content: [{ type: 'text', text }], source: { kind: 'human' },
      }));
      await handle.agent.whenIdle();
    },
  };
}

for (const codexMode of [true, false]) {
  test(`real dsh native tool loop and follow-up with codexMode=${codexMode}`, { skip, timeout: 30000 }, async (t) => {
    const resources = cleanupScope(t);
    const directory = await mkdtemp(join(tmpdir(), 'dsh-codex-tool-loop-'));
    resources.after(() => rm(directory, { recursive: true, force: true }));
    await writeFile(join(directory, 'source.txt'), 'before\n');
    const calls = [
      { id: 'read-source', name: 'read', arguments: { file_path: 'source.txt' } },
      { id: 'denied-write', name: 'write', arguments: { file_path: 'blocked.txt', content: 'denied' } },
      { id: 'write-copy', name: 'write', arguments: { file_path: 'result.txt', content: 'before\n' } },
      { id: 'edit-copy', name: 'edit', arguments: { file_path: 'result.txt', old_string: 'before', new_string: 'after' } },
      { id: 'bash-check', name: 'bash', arguments: {
        description: 'Verify the edited file', workdir: directory,
        command: 'node -e \'const fs = require("node:fs"); if (fs.readFileSync("result.txt", "utf8") !== "after\\n") process.exit(1); console.log("verified-after")\'',
      } },
      { id: 'read-followup', name: 'read', arguments: { file_path: 'result.txt' } },
    ];
    const upstream = await fakeUpstream(resources, [
      responseEvents([calls[0]]), responseEvents(calls.slice(1, 3)),
      responseEvents([calls[3]]), responseEvents([calls[4]]),
      responseEvents([], 'Edited and verified.'),
      responseEvents([calls[5]]), responseEvents([], 'Follow-up complete.'),
    ]);
    const Adapter = await loadAdapter(directory);
    const ctx = await mountRuntime(resources, directory);
    const invocations = [];
    class ObservedAdapter extends Adapter {
      async prepareCall(...args) {
        const prepared = await super.prepareCall(...args);
        return { ...prepared, stream(options) { invocations.push(options); return prepared.stream(options); } };
      }
    }
    ctx.llm.registerAdapter(['anyrelay'], new ObservedAdapter({
      options: () => settings(upstream.baseURL, codexMode), resolveApiKey: async () => syntheticKey,
    }));
    const errors = [];
    const text = [];
    const sessionEvents = [];
    ctx.on('agent/error', ({ error }) => errors.push(error));
    ctx.on('session/event', (_session, event) => sessionEvents.push(event));
    ctx.on('agent/assistant-stream', ({ frame }) => {
      if (frame.type === 'chunk' && frame.chunk.type === 'text-delta') text.push(frame.chunk.text);
    });
    const handle = await ctx.agents.create({
      sessionId: 'offline-native-agent', meta: { cwd: directory },
      agentOptions: { provider: 'anyrelay', model: 'offline-gpt' },
    });
    resources.after(() => handle.dispose());
    const prompt = (value) => sdk.get('dsh-llm').createUserMessage({
      content: [{ type: 'text', text: value }], source: { kind: 'human' },
    });
    handle.agent.followup(prompt('Read source.txt, copy it, edit before to after, and verify it.'));
    await handle.agent.whenIdle();
    assert.deepEqual(errors, [], 'the real AgentLoop must complete the first tool turn');
    handle.agent.followup(prompt('Read back result.txt.'));
    await handle.agent.whenIdle();
    assert.deepEqual(errors, [], 'a follow-up must reuse the prior tool history');
    assert.deepEqual(upstream.failures, []);
    assert.equal(upstream.requests.length, 7);
    assert.equal(handle.agent.status, 'idle');
    assert.match(text.join(''), /Edited and verified\./);
    assert.match(text.join(''), /Follow-up complete\./);
    assert.equal(sessionEvents.filter((event) => event.type === 'turn/start').length, 2);
    assert.equal(await readFile(join(directory, 'result.txt'), 'utf8'), 'after\n');
    await assert.rejects(stat(join(directory, 'blocked.txt')), { code: 'ENOENT' });

    const schemas = ctx.tools.schemas();
    assert.deepEqual(schemas.map((tool) => tool.name).sort(), ['bash', 'edit', 'read', 'write']);
    for (const [index, request] of upstream.requests.entries()) {
      assert.equal(new URL(request.url, upstream.baseURL).pathname, '/v1/responses');
      assert.equal(request.method, 'POST');
      assert.equal(request.authorization, `Bearer ${syntheticKey}`);
      assert.match(JSON.stringify(request.body), /Host policy: never write blocked\.txt/);
      assert.equal(JSON.stringify(request.body).includes('Codex behavior adapted for dsh'), codexMode);
      if (codexMode) assert.match(JSON.stringify(request.body), /dsh/i);
      assert.equal(request.body.tool_choice, undefined, 'the built-in SDK leaves automatic tool choice implicit');
      assert.deepEqual(request.body.tools.map((tool) => tool.name), invocations[index].tools.map((tool) => tool.name));
      for (const schema of schemas) {
        const transmitted = request.body.tools.find((tool) => tool.name === schema.name);
        assert.deepEqual(transmitted.parameters, schema.parameters);
        assert.equal(transmitted.description, schema.description);
      }
    }
    assert.match(toolResult(upstream.requests[1], 'read-source').output, /1: before/);
    assert.match(toolResult(upstream.requests[2], 'denied-write').output, /Error: Host policy denied/s);
    assert.ok(toolResult(upstream.requests[2], 'write-copy'));
    assert.ok(toolResult(upstream.requests[3], 'edit-copy'));
    assert.match(toolResult(upstream.requests[4], 'bash-check').output, /verified-after/);
    assert.match(toolResult(upstream.requests[6], 'read-followup').output, /1: after/);
    for (const call of calls) {
      const replayed = upstream.requests.at(-1).body.input.find((item) => item.type === 'function_call' && item.call_id === call.id);
      assert.ok(replayed, `the original call_id must survive replay: ${call.id}`);
      assert.equal(replayed.name, call.name);
      assert.deepEqual(JSON.parse(replayed.arguments), call.arguments);
    }
  });
}

test('codexMode leaves requests without tools unchanged and preserves host instruction layers', { skip, timeout: 15000 }, async (t) => {
  const resources = cleanupScope(t);
  const directory = await mkdtemp(join(tmpdir(), 'dsh-codex-no-tools-'));
  resources.after(() => rm(directory, { recursive: true, force: true }));
  const upstream = await fakeUpstream(resources, [responseEvents([], 'Done.')]);
  const Adapter = await loadAdapter(directory);
  const adapter = new Adapter({ options: () => settings(upstream.baseURL, true), resolveApiKey: async () => syntheticKey });
  const chunks = [];
  for await (const chunk of adapter.stream({
    provider: 'anyrelay', model: 'offline-gpt', system: 'Direct host instruction.', tools: [],
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'Existing system layer.' }] },
      { role: 'developer', content: [{ type: 'text', text: 'Existing developer layer.' }] },
      { role: 'user', content: [{ type: 'text', text: 'Hello.' }] },
    ], signal: new AbortController().signal,
  })) chunks.push(chunk);
  assert.equal(upstream.requests.length, 1);
  for (const layer of ['Direct host instruction.', 'Existing system layer.', 'Existing developer layer.']) assert.ok(JSON.stringify(upstream.requests[0].body).includes(layer));
  assert.doesNotMatch(JSON.stringify(upstream.requests[0].body), /Codex behavior adapted for dsh/);
  assert.ok(upstream.requests[0].body.tools === undefined || upstream.requests[0].body.tools.length === 0);
  assert.equal(upstream.requests[0].body.tool_choice, undefined);
  assert.equal(chunks.at(-1).type, 'finish');
  assert.ok(chunks.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'Done.'));
});

test('real dsh PTC AgentLoop preserves nested native tools and host policy', { skip: ptcSkip, timeout: 30000 }, async (t) => {
  const resources = cleanupScope(t);
  const directory = await mkdtemp(join(tmpdir(), 'dsh-codex-ptc-loop-'));
  resources.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'source.txt'), 'ptc-before\n');
  const program = [
    'let denied = false;',
    'try { await tools.write({ file_path: "blocked.txt", content: "denied" }); }',
    'catch (error) { denied = true; console.log("host-denial", error.message); }',
    'if (!denied) throw new Error("Host policy was bypassed");',
    'const source = await tools.read({ file_path: "source.txt" });',
    'await tools.write({ file_path: "result.txt", content: "ptc-before\\n" });',
    'await tools.edit({ file_path: "result.txt", old_string: "ptc-before", new_string: "ptc-after" });',
    'const edited = await tools.read({ file_path: "result.txt" });',
    'const checked = await tools.bash({ description: "Verify the edited PTC file", command: "test -f result.txt && printf verified-ptc" });',
    'return { denied, source, edited, checked };',
  ].join('\n');
  const call = { id: 'run-native-sequence', name: 'run_code', arguments: {
    description: 'Read, write, edit and verify using the native SDK', code: program,
  } };
  const upstream = await fakeUpstream(resources, [responseEvents([call]), responseEvents([], 'PTC workflow complete.')]);
  const Adapter = await loadAdapter(directory);
  const ctx = await mountRuntime(resources, directory, 'ptc');
  ctx.llm.registerAdapter(['anyrelay'], new Adapter({
    options: () => settings(upstream.baseURL, true), resolveApiKey: async () => syntheticKey,
  }));
  const errors = [];
  const events = [];
  const text = [];
  ctx.on('agent/error', ({ error }) => errors.push(error));
  ctx.on('session/event', (_session, event) => events.push(event));
  ctx.on('agent/assistant-stream', ({ frame }) => {
    if (frame.type === 'chunk' && frame.chunk.type === 'text-delta') text.push(frame.chunk.text);
  });
  const handle = await ctx.agents.create({
    sessionId: 'offline-ptc-agent', meta: { cwd: directory },
    agentOptions: { provider: 'anyrelay', model: 'offline-gpt' },
  });
  resources.after(() => handle.dispose());
  handle.agent.followup(sdk.get('dsh-llm').createUserMessage({
    content: [{ type: 'text', text: 'Run the native file workflow through the programmatic SDK.' }], source: { kind: 'human' },
  }));
  await handle.agent.whenIdle();
  assert.deepEqual(errors, []);
  assert.deepEqual(upstream.failures, []);
  assert.equal(upstream.requests.length, 2);
  assert.match(text.join(''), /PTC workflow complete\./);
  assert.equal(await readFile(join(directory, 'result.txt'), 'utf8'), 'ptc-after\n');
  await assert.rejects(stat(join(directory, 'blocked.txt')), { code: 'ENOENT' });
  for (const request of upstream.requests) {
    assert.deepEqual(request.body.tools.map((tool) => tool.name), ['run_code']);
    assert.match(JSON.stringify(request.body), /Codex/i);
    assert.match(JSON.stringify(request.body), /Host policy: never write blocked\.txt/);
    assert.match(JSON.stringify(request.body), /run_code/);
  }
  const replay = toolResult(upstream.requests[1], call.id);
  assert.ok(replay, 'PTC must replay the original outer function call ID');
  assert.doesNotMatch(replay.output, /^\[tool error\]/);
  assert.match(replay.output, /host-denial.*Host policy denied/s);
  assert.match(replay.output, /ptc-after/);
  assert.match(replay.output, /verified-ptc/);
  const nested = events.filter((event) => event.type === 'tool/ptc-dispatch').map((event) => event.data);
  assert.deepEqual(nested.map((dispatch) => dispatch.name), ['write', 'read', 'write', 'edit', 'read', 'bash']);
  assert.equal(nested[0].isError, true);
  for (const dispatch of nested) assert.equal(dispatch.rootCallId, `${call.id}|item_${call.id}`);
  for (const dispatch of nested.slice(1)) assert.equal(dispatch.isError, false);
});

test('real LlmRuntime validates reasoning choices before upstream I/O', { skip, timeout: 15000 }, async (t) => {
  const resources = cleanupScope(t);
  const directory = await mkdtemp(join(tmpdir(), 'dsh-codex-reasoning-'));
  resources.after(() => rm(directory, { recursive: true, force: true }));
  const upstream = await fakeUpstream(resources, Array.from({ length: 3 }, () => responseEvents([], 'Ready.')));
  const Adapter = await loadAdapter(directory);
  const configuration = {
    ...settings(upstream.baseURL, true), defaultReasoningEffort: 'auto',
    models: [
      { id: 'gpt-6.1-sol', protocol: 'responses' },
      { id: 'gpt-6-luna', protocol: 'responses' },
      { id: 'offline-unknown', protocol: 'responses' },
      { id: 'gpt-6-sol', protocol: 'anthropic' },
    ],
  };
  const ctx = new (sdk.get('cordis').Context)();
  resources.after(() => ctx.fiber.dispose());
  await ctx.plugin(sdk.get('dsh-llm').LlmRuntime);
  ctx.llm.registerAdapter(['anyrelay'], new Adapter({ options: () => configuration, resolveApiKey: async () => syntheticKey }));
  const route = { provider: 'anyrelay', model: 'gpt-6.1-sol' };
  const known = await ctx.llm.resolveModelInfo(route.provider, route.model);
  assert.ok(known.reasoning.efforts.some((effort) => effort.id === 'high' && typeof effort.name === 'string'));
  assert.equal(known.reasoning.defaultEffort, undefined);
  assert.equal((await ctx.llm.resolveCallConfig(route)).reasoningEffort, undefined);
  assert.equal((await ctx.llm.resolveCallConfig({ ...route, reasoningEffort: 'high' })).reasoningEffort, 'high');
  for (const model of ['offline-unknown', 'gpt-6-sol']) {
    assert.equal((await ctx.llm.resolveModelInfo('anyrelay', model)).reasoning, undefined);
  }
  for (const choice of [
    { ...route, reasoningEffort: 'invalid-level' },
    { ...route, reasoningEffort: 'auto' },
    { ...route, model: 'gpt-6-luna', reasoningEffort: 'ultra' },
    { ...route, model: 'offline-unknown', reasoningEffort: 'high' },
    { ...route, model: 'gpt-6-sol', reasoningEffort: 'high' },
  ]) {
    await assert.rejects(ctx.llm.prepareCall(choice), { code: 'UNSUPPORTED_REASONING_EFFORT' });
  }
  assert.equal(upstream.requests.length, 0, 'unsupported choices must fail during real SDK preflight');
  async function runPrepared(config) {
    const prepared = await ctx.llm.prepareCall(config);
    const chunks = [];
    for await (const chunk of prepared.stream({
      ...prepared.config, messages: [sdk.get('dsh-llm').createUserMessage({
        content: [{ type: 'text', text: 'Hello.' }], source: { kind: 'human' },
      })], signal: new AbortController().signal,
    })) chunks.push(chunk);
    assert.equal(chunks.at(-1).type, 'finish');
    assert.equal(chunks.at(-1).reason.kind, 'stop');
    return prepared;
  }
  assert.equal((await runPrepared(route)).config.reasoningEffort, undefined);
  await runPrepared({ ...route, reasoningEffort: 'high' });
  configuration.defaultReasoningEffort = 'high';
  assert.equal((await ctx.llm.resolveCallConfig(route)).reasoningEffort, 'high');
  const defaulted = await runPrepared(route);
  assert.equal(defaulted.adapterDefaults.reasoningEffort, true);
  assert.equal(defaulted.config.reasoningEffort, 'high');
  assert.deepEqual(upstream.failures, []);
  assert.equal(upstream.requests.length, 3);
  assert.equal(upstream.requests[0].body.reasoning, undefined);
  for (const request of upstream.requests.slice(1)) {
    assert.deepEqual(request.body.reasoning, { effort: 'medium' });
    assert.ok(request.body.input.some(item => item.type === 'configuration_update' && item.reasoning.effort === 'high'), 'the official SDK carries explicit effort in its configuration update');
  }
});

for (const completion of ['terminal output', 'arguments.done', 'output_item.done']) {
  test(`real GPT AgentLoop characterizes partial arguments with ${completion}`, { skip, timeout: 30000 }, async (t) => {
    const resources = cleanupScope(t);
    const directory = await mkdtemp(join(tmpdir(), 'dsh-responses-recovery-'));
    resources.after(() => rm(directory, { recursive: true, force: true }));
    const write = { id: 'preserved-write-call', name: 'write', arguments: {
      file_path: 'recovered.txt', content: 'canonical complete ✓\n',
    } };
    const read = { id: 'read-recovered-call', name: 'read', arguments: { file_path: 'recovered.txt' } };
    const upstream = await fakeUpstream(resources, [
      recoveredResponseEvents(write, completion), responseEvents([read]),
      responseEvents([], 'Recovered and verified.'),
    ]);
    const conversation = await nativeConversation(resources, directory, upstream);
    await conversation.followup('Write recovered.txt and read it back.');
    assert.deepEqual(upstream.failures, []);
    if (completion !== 'output_item.done') {
      assert.equal(conversation.errors.length, 1, 'the built-in SDK rejects a tool call without output_item.done');
      assert.equal(conversation.errors[0].code, 'PI_AI_ERROR');
      assert.match(conversation.errors[0].message, /unfinished tool call/);
      assert.equal(upstream.requests.length, 1);
      assert.deepEqual(conversation.results, []);
      await assert.rejects(stat(join(directory, 'recovered.txt')), { code: 'ENOENT' });
      return;
    }
    assert.deepEqual(conversation.errors, []);
    assert.equal(upstream.requests.length, 3);
    assert.equal(await readFile(join(directory, 'recovered.txt'), 'utf8'), write.arguments.content);
    assert.deepEqual(conversation.results.map((result) => result.callId), [write, read].map(call => `${call.id}|item_${call.id}`));
    assert.equal(conversation.results[0].name, 'write');
    assert.deepEqual(conversation.results[0].arguments, write.arguments);
    for (const execution of conversation.results) assert.equal(execution.result.isError, false);

    const firstAttempt = conversation.frames.find((frame) => frame.type === 'start').attemptId;
    const deltas = conversation.frames.filter((frame) => frame.type === 'chunk' && frame.attemptId === firstAttempt && frame.chunk.type === 'tool-call-delta');
    assert.ok(deltas.length >= 1, 'the real SDK must receive an argument delta');
    for (const frame of deltas) assert.equal(frame.chunk.id, `${write.id}|item_${write.id}`, 'streamed call IDs must stay consistent');
    const replay = upstream.requests[1].body.input.find((item) => item.type === 'function_call' && item.call_id === write.id);
    assert.ok(replay, 'the recovered call must replay under its original call_id');
    assert.equal(replay.name, write.name);
    assert.deepEqual(JSON.parse(replay.arguments), write.arguments);
    assert.ok(toolResult(upstream.requests[1], write.id));
    assert.match(toolResult(upstream.requests[2], read.id).output, /canonical complete ✓/);
    assert.ok(conversation.frames.some((frame) => frame.type === 'chunk' && frame.chunk.type === 'text-delta' && frame.chunk.text === 'Recovered and verified.'));
  });
}

test('real Gemini AgentLoop replays signed calls and returns native function responses', { skip, timeout: 30000 }, async (t) => {
  const resources = cleanupScope(t);
  const directory = await mkdtemp(join(tmpdir(), 'dsh-gemini-tool-loop-'));
  resources.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'source.txt'), 'Gemini native tool result\n');
  const nativePart = { functionCall: { name: 'read', args: { file_path: 'source.txt' } }, thoughtSignature: 'b2ZmbGluZS1uYXRpdmUtc2lnbmF0dXJl' };
  // Gemini is fetched non-streamed, so one JSON body carries parts, finish and usage together.
  const events = (parts) => ({
    candidates: [{ index: 0, content: { role: 'model', parts }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 10, totalTokenCount: 30 },
  });
  const upstream = await fakeUpstream(resources, [events([nativePart]), events([{ text: 'Gemini read complete.' }])]);
  const conversation = await nativeConversation(resources, directory, upstream, 'gemini');
  await conversation.followup('Read source.txt through the native tool.');
  assert.deepEqual(conversation.errors, []);
  assert.deepEqual(upstream.failures, []);
  assert.equal(upstream.requests.length, 2);
  assert.equal(conversation.results.length, 1);
  assert.equal(conversation.results[0].name, 'read');
  for (const request of upstream.requests) {
    assert.equal(request.url, '/v1beta/models/offline-gemini:generateContent');
    assert.equal(request.authorization, undefined);
    assert.equal(request.googleApiKey, syntheticKey);
    assert.ok(request.body.tools[0].functionDeclarations.some((tool) => tool.name === 'read'));
    assert.match(request.body.systemInstruction.parts[0].text, /Host policy: never write blocked\.txt/);
  }
  const parts = upstream.requests[1].body.contents.flatMap((message) => message.parts);
  assert.deepEqual(parts.find((part) => part.functionCall), nativePart);
  const result = parts.find((part) => part.functionResponse).functionResponse;
  assert.equal(result.name, 'read');
  assert.equal(result.id, undefined, 'a synthetic dsh id must not be sent as a native Gemini id');
  assert.match(result.response.output, /Gemini native tool result/);
  assert.ok(conversation.frames.some((frame) => frame.type === 'chunk' && frame.chunk.type === 'text-delta' && frame.chunk.text === 'Gemini read complete.'));
});

test('real Anthropic AgentLoop keeps parallel results, failures and later tool rounds in order', { skip, timeout: 30000 }, async (t) => {
  const resources = cleanupScope(t);
  const directory = await mkdtemp(join(tmpdir(), 'dsh-anthropic-tool-rounds-'));
  resources.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'a.txt'), 'source A\n');
  await writeFile(join(directory, 'b.txt'), 'source B\n');
  const calls = [
    { id: 'anthropic-read-a', name: 'read', arguments: { file_path: 'a.txt' } },
    { id: 'anthropic-read-b', name: 'read', arguments: { file_path: 'b.txt' } },
    { id: 'anthropic-denied-write', name: 'write', arguments: { file_path: 'blocked.txt', content: 'denied' } },
    { id: 'anthropic-write-copy', name: 'write', arguments: { file_path: 'result.txt', content: 'joined before\n' } },
    { id: 'anthropic-edit-copy', name: 'edit', arguments: { file_path: 'result.txt', old_string: 'before', new_string: 'after' } },
    { id: 'anthropic-read-copy', name: 'read', arguments: { file_path: 'result.txt' } },
    { id: 'anthropic-read-followup', name: 'read', arguments: { file_path: 'result.txt' } },
  ];
  const upstream = await fakeUpstream(resources, [
    anthropicEvents(calls.slice(0, 3), 'I will inspect both files.'),
    anthropicEvents([calls[3]]), anthropicEvents([calls[4]]), anthropicEvents([calls[5]]),
    anthropicEvents([], 'Anthropic workflow complete.'),
    anthropicEvents([calls[6]]), anthropicEvents([], 'Anthropic follow-up complete.'),
  ]);
  const conversation = await nativeConversation(resources, directory, upstream, 'anthropic');
  await conversation.followup('Read a.txt and b.txt, then create and edit result.txt.');
  assert.deepEqual(conversation.errors, []);
  await conversation.followup('Read result.txt again.');
  assert.deepEqual(conversation.errors, []);
  assert.deepEqual(upstream.failures, []);
  assert.equal(upstream.requests.length, 7);
  assert.equal(conversation.handle.agent.status, 'idle');
  assert.equal(await readFile(join(directory, 'result.txt'), 'utf8'), 'joined after\n');
  await assert.rejects(stat(join(directory, 'blocked.txt')), { code: 'ENOENT' });
  assert.equal(conversation.results.length, calls.length);
  const denied = conversation.results.find((execution) => execution.callId === calls[2].id);
  assert.equal(denied.result.isError, true);
  for (const execution of conversation.results.filter((result) => result.callId !== calls[2].id)) {
    assert.equal(execution.result.isError, false);
  }
  const originalCalls = new Map(calls.map((call) => [call.id, call]));
  for (const request of upstream.requests) {
    assert.equal(new URL(request.url, upstream.baseURL).pathname, '/v1/messages');
    assert.equal(request.anthropicApiKey, syntheticKey);
    assert.match(JSON.stringify(request.body.system), /Host policy: never write blocked\.txt/);
    for (const [index, message] of request.body.messages.entries()) {
      const uses = (Array.isArray(message.content) ? message.content : []).filter((block) => block.type === 'tool_use');
      if (uses.length === 0) continue;
      assert.equal(message.role, 'assistant');
      const following = request.body.messages[index + 1];
      assert.equal(following?.role, 'user', 'each completed tool round must immediately receive its own results');
      const results = following.content.filter((block) => block.type === 'tool_result');
      assert.deepEqual(results.map((result) => result.tool_use_id), uses.map((use) => use.id));
      for (const use of uses) {
        assert.equal(use.name, originalCalls.get(use.id).name);
        assert.deepEqual(use.input, originalCalls.get(use.id).arguments);
      }
      for (const result of results) {
        assert.equal(result.is_error === true, result.tool_use_id === calls[2].id);
        if (result.tool_use_id === calls[2].id) assert.match(JSON.stringify(result.content), /Host policy denied/);
      }
    }
  }
  const parallelResults = upstream.requests[1].body.messages.at(-1).content;
  assert.deepEqual(parallelResults.map((result) => result.tool_use_id), calls.slice(0, 3).map((call) => call.id));
  assert.match(JSON.stringify(parallelResults[0].content), /1: source A/);
  assert.match(JSON.stringify(parallelResults[1].content), /1: source B/);
  assert.equal(parallelResults[2].is_error, true);
  const replayedResults = upstream.requests.at(-1).body.messages.flatMap((message) => message.content).filter((block) => block.type === 'tool_result');
  assert.deepEqual(replayedResults.map((result) => result.tool_use_id), calls.map((call) => call.id));
  assert.match(JSON.stringify(replayedResults.at(-1).content), /1: joined after/);
  const followupMessages = upstream.requests[5].body.messages;
  const completed = followupMessages.findIndex((message) => message.role === 'assistant' && message.content.some((block) => block.type === 'text' && block.text === 'Anthropic workflow complete.'));
  const followup = followupMessages.findIndex((message) => message.role === 'user' && (message.content === 'Read result.txt again.' || Array.isArray(message.content) && message.content.some((block) => block.type === 'text' && block.text === 'Read result.txt again.')));
  assert.ok(completed >= 0 && followup > completed, 'follow-up text must follow the completed first turn');
  assert.ok(conversation.frames.some((frame) => frame.type === 'chunk' && frame.chunk.type === 'text-delta' && frame.chunk.text === 'Anthropic follow-up complete.'));
});
