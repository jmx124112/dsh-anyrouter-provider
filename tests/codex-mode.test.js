import test from 'node:test';
import assert from 'node:assert/strict';
import { codexRequestOptions, reasoningMetadata } from '../lib/codex.js';
import { buildBody } from '../lib/wire.js';
import { buildAnthropicBody } from '../lib/anthropic-wire.js';

const hostSystem = 'HOST_SYSTEM: Work only in the active project and respect its permission policy.';
const messages = [
  { role: 'system', content: [{ type: 'text', text: 'HOST_PROJECT: preserve the local draft.' }] },
  { role: 'developer', content: [{ type: 'text', text: 'HOST_PRESET: use the currently supplied tool schemas.' }] },
  { role: 'user', content: [{ type: 'text', text: 'Fix the failing calculation and verify it.' }] },
];
const readTool = { name: 'read', description: 'Read a project file', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } };
const request = { model: 'gpt-6.1-sol', system: hostSystem, messages, tools: [readTool] };

test('Codex tool requests preserve host instructions, tool schemas and relay constraints', () => {
  const before = structuredClone(request);
  const prepared = codexRequestOptions(request, true);
  const body = buildBody(prepared);
  assert.match(body.instructions, /Codex behavior adapted for dsh/);
  for (const marker of ['HOST_SYSTEM', 'HOST_PROJECT', 'HOST_PRESET']) assert.ok(body.instructions.includes(marker));
  assert.ok(body.instructions.indexOf('HOST_SYSTEM') > body.instructions.indexOf('Codex behavior'));
  assert.deepEqual(body.tools, buildBody(request).tools);
  assert.deepEqual(body.input, buildBody(request).input);
  assert.equal(body.store, true);
  assert.equal(body.include, undefined);
  assert.equal(body.reasoning, undefined);
  assert.deepEqual(request, before);
  assert.equal(prepared.tools, request.tools);
  assert.equal(prepared.messages, request.messages);
});

test('disabled mode and calls without tools retain the original request exactly', () => {
  assert.equal(codexRequestOptions(request, false), request);
  assert.deepEqual(buildBody(codexRequestOptions(request, false)), buildBody(request));
  for (const tools of [undefined, []]) {
    const auxiliary = { ...request, tools, system: 'Generate a short conversation title.' };
    assert.equal(codexRequestOptions(auxiliary), auxiliary);
    assert.deepEqual(buildBody(codexRequestOptions(auxiliary)), buildBody(auxiliary));
  }
});

test('PTC keeps its runtime SDK and sole run_code transport instead of fabricated native tools', () => {
  const ptc = { ...request, system: hostSystem + '\nHOST_PTC_SDK: await tools.read({ file_path });', tools: [{ name: 'run_code', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } }] };
  const body = buildBody(codexRequestOptions(ptc));
  assert.match(body.instructions, /HOST_PTC_SDK/);
  assert.match(body.instructions, /Available function names: run_code\./);
  assert.deepEqual(body.tools, buildBody(ptc).tools);
  assert.deepEqual(body.tools.map((tool) => tool.name), ['run_code']);
});

test('Anthropic receives the adapted prompt and retains its tool-result wire format', () => {
  const history = [
    ...messages,
    { role: 'assistant', content: [{ type: 'tool-call', id: 'read-1', name: 'read', arguments: '{"file_path":"src/math.js"}' }] },
    { role: 'tool', toolCallId: 'read-1', content: [{ type: 'text', text: 'return a - b;' }] },
  ];
  const options = { ...request, model: 'claude-opus-4-6', messages: history };
  const body = buildAnthropicBody(codexRequestOptions(options));
  assert.match(body.system, /Codex behavior adapted for dsh/);
  assert.ok(body.system.includes(hostSystem));
  assert.deepEqual(body.tools, buildAnthropicBody(options).tools);
  assert.deepEqual(body.messages, buildAnthropicBody(options).messages);
  assert.equal(body.messages.at(-1).content[0].type, 'tool_result');
  assert.equal(body.messages.at(-1).content[0].tool_use_id, 'read-1');
  assert.equal(body.thinking, undefined);
});

test('model reasoning metadata uses exact Responses catalog matches and valid SDK names', () => {
  const known = reasoningMetadata('gpt-6.1-sol', 'responses');
  assert.deepEqual(known.efforts.map((effort) => effort.id), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.ok(known.efforts.every((effort) => typeof effort.name === 'string' && effort.name.length > 0));
  assert.equal(known.defaultEffort, undefined);
  assert.equal(reasoningMetadata('gpt-6.1-sol', 'responses', 'high').defaultEffort, 'high');
  assert.equal(reasoningMetadata('gpt-6.1-sol', 'anthropic'), undefined);
  assert.equal(reasoningMetadata('gpt-6.1-sol-custom', 'responses'), undefined);
  assert.equal(reasoningMetadata('claude-opus-4-6', 'anthropic'), undefined);
  assert.equal(reasoningMetadata('custom-model', 'responses'), undefined);
  assert.equal(reasoningMetadata('constructor', 'responses'), undefined);
});

test('configured unsupported defaults fall back to upstream auto without advertising extra efforts', () => {
  const lower = reasoningMetadata('gpt-5.5', 'responses', 'ultra');
  assert.deepEqual(lower.efforts.map((effort) => effort.id), ['low', 'medium', 'high', 'xhigh']);
  assert.equal(lower.defaultEffort, undefined);
  assert.equal(reasoningMetadata('gpt-6-luna', 'responses', 'ultra').defaultEffort, undefined);
  const body = buildBody({ ...request, reasoningEffort: reasoningMetadata('gpt-6.1-sol', 'responses', 'high').defaultEffort });
  assert.deepEqual(body.reasoning, { effort: 'high' });
  assert.equal(body.reasoning.summary, undefined);
});
