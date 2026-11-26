import test from 'node:test';
import assert from 'node:assert/strict';
import { codexRequestOptions, reasoningMetadata } from '../lib/codex.js';

const hostSystem = 'HOST_SYSTEM: Work only in the active project and respect its permission policy.';
const messages = [
  { role: 'system', content: [{ type: 'text', text: 'HOST_PROJECT: preserve the local draft.' }] },
  { role: 'developer', content: [{ type: 'text', text: 'HOST_PRESET: use the currently supplied tool schemas.' }] },
  { role: 'user', content: [{ type: 'text', text: 'Fix the failing calculation and verify it.' }] },
];
const readTool = { name: 'read', description: 'Read a project file', parameters: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } };
const request = { model: 'gpt-6.1-sol', system: hostSystem, messages, tools: [readTool] };

test('Codex requests preserve host instructions and references without owning the protocol', () => {
  const before = structuredClone(request);
  const prepared = codexRequestOptions(request, true);
  assert.match(prepared.system, /Codex behavior adapted for dsh/);
  assert.match(prepared.system, /HOST_SYSTEM/);
  assert.ok(prepared.system.indexOf('HOST_SYSTEM') > prepared.system.indexOf('Codex behavior'));
  assert.equal(prepared.tools, request.tools);
  assert.equal(prepared.messages, request.messages);
  assert.deepEqual(request, before);
});

test('disabled mode and calls without tools retain the original request exactly', () => {
  assert.equal(codexRequestOptions(request, false), request);
  for (const tools of [undefined, []]) {
    const auxiliary = { ...request, tools, system: 'Generate a short conversation title.' };
    assert.equal(codexRequestOptions(auxiliary), auxiliary);
  }
});

test('PTC keeps the supplied SDK and its run_code transport', () => {
  const ptc = { ...request, system: hostSystem + '\nHOST_PTC_SDK: await tools.read({ file_path });', tools: [{ name: 'run_code', parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] } }] };
  const prepared = codexRequestOptions(ptc);
  assert.match(prepared.system, /HOST_PTC_SDK/);
  assert.match(prepared.system, /Available function names: run_code\./);
  assert.equal(prepared.tools, ptc.tools);
});

test('public reasoning metadata stays an exact-match source, not an SDK protocol implementation', () => {
  const known = reasoningMetadata('gpt-6.1-sol', 'responses');
  assert.deepEqual(known.efforts.map(effort => effort.id), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.equal(reasoningMetadata('gpt-6.1-sol', 'responses', 'high').defaultEffort, 'high');
  for (const [model, protocol] of [['gpt-6.1-sol', 'anthropic'], ['custom-model', 'responses'], ['constructor', 'responses']]) {
    assert.equal(reasoningMetadata(model, protocol), undefined);
  }
  assert.equal(reasoningMetadata('gpt-5.5', 'responses', 'ultra').defaultEffort, undefined);
});
