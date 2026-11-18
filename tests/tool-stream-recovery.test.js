import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const context = vm.createContext({});
const module = new vm.SourceTextModule(await readFile(new URL('../lib/translate.js', import.meta.url), 'utf8'), { context });
await module.link(() => new vm.SourceTextModule('export class LlmError extends Error { constructor(message, code) { super(message); this.code = code; } }', { context }));
await module.evaluate();
async function translate(events) {
  const chunks = [];
  for await (const chunk of module.namespace.translateResponses(events)) chunks.push(chunk);
  return JSON.parse(JSON.stringify(chunks));
}
const args = JSON.stringify({ pattern: '*.js', path: '/fixture/project' });
const added = (id, callId, name = 'glob', argumentsText = '') => ({ type: 'response.output_item.added', item: { id, type: 'function_call', call_id: callId, name, arguments: argumentsText } });
const delta = (id, text) => ({ type: 'response.function_call_arguments.delta', item_id: id, delta: text });
const complete = (output) => ({ type: 'response.completed', response: { status: 'completed', ...(output ? { output } : {}) } });
const finalItem = (id, callId, name = 'glob', argumentsText = args) => ({ id, type: 'function_call', call_id: callId, name, arguments: argumentsText });
const tools = (chunks) => chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block);

test('arguments.done preserves tool identity and complete arguments without output_item.done', async () => {
  const chunks = await translate([
    added('fc-1', 'call-1'), delta('fc-1', args.slice(0, 15)),
    { type: 'response.function_call_arguments.done', item_id: 'fc-1', arguments: args }, complete(),
  ]);
  assert.deepEqual(tools(chunks), [{ type: 'tool-call', id: 'call-1', name: 'glob', arguments: args }]);
  assert.ok(chunks.filter((chunk) => chunk.type === 'tool-call-delta').every((chunk) => chunk.id === 'call-1'));
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls');
});

test('terminal output restores a complete function call when argument deltas are partial', async () => {
  const chunks = await translate([
    added('fc-1', 'call-1'), delta('fc-1', '{"pattern":'), complete([finalItem('fc-1', 'call-1')]),
  ]);
  assert.deepEqual(tools(chunks), [{ type: 'tool-call', id: 'call-1', name: 'glob', arguments: args }]);
});

test('regular completed items use canonical arguments rather than a delivered prefix', async () => {
  const chunks = await translate([
    added('fc-1', 'call-1'), delta('fc-1', args.slice(0, -5)),
    { type: 'response.output_item.done', item: finalItem('fc-1', 'call-1') }, complete(),
  ]);
  assert.equal(tools(chunks)[0].arguments, args);
  assert.equal(tools(chunks)[0].id, 'call-1');
});

test('interleaved calls recover by identity when terminal output order differs', async () => {
  const secondArgs = '{"file_path":"src/math.js"}';
  const chunks = await translate([
    added('fc-1', 'call-1'), added('fc-2', 'call-2', 'read'),
    delta('fc-2', '{"file_path":'), delta('fc-1', '{"pattern":'),
    complete([finalItem('different-final-id', 'call-2', 'read', secondArgs), finalItem('fc-1', 'call-1')]),
  ]);
  assert.deepEqual(tools(chunks), [
    { type: 'tool-call', id: 'call-1', name: 'glob', arguments: args },
    { type: 'tool-call', id: 'call-2', name: 'read', arguments: secondArgs },
  ]);
});
