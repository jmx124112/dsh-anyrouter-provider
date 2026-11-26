import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { discoverUpstreamModels, inferModelProtocol, mergeModelCatalog } from '../lib/model-discovery.js';

test('server discovery resolves saved credentials, asks /models and only returns explicit metadata', async () => {
  let request;
  const result = await discoverUpstreamModels({ baseURL: 'https://relay.test/v1/?old=1', resolveApiKey: async () => 'secret-key', fetchImpl: async (url, init) => {
    request = { url, init };
    return { ok: true, json: async () => ({ data: [{ id: 'gpt-new', api_key: 'secret-key' }, { id: 'gemini-new', contextWindow: 123, inputModalities: ['text', 'image'] }, { id: 'gpt-new' }, null] }) };
  } });
  assert.equal(request.url, 'https://relay.test/v1/models');
  assert.equal(request.init.headers.Authorization, 'Bearer secret-key');
  assert.equal(request.init.redirect, 'error');
  assert.deepEqual(result, [{ id: 'gpt-new' }, { id: 'gemini-new', contextWindow: 123, inputModalities: ['text', 'image'] }]);
  assert.ok(!JSON.stringify(result).includes('secret-key'));
});

test('upstream, credential and malformed response errors never expose key or body', async () => {
  for (const fetchImpl of [async () => { throw new Error('secret-key'); }, async () => ({ ok: false, status: 401 }), async () => ({ ok: true, json: async () => ({ error: 'secret-key' }) })]) {
    await assert.rejects(discoverUpstreamModels({ baseURL: 'https://relay.test/v1', resolveApiKey: async () => 'secret-key', fetchImpl }), (error) => !error.message.includes('secret-key') && /refresh failed/.test(error.message));
  }
});

test('mapping and merge retain existing metadata and leave unknown capacities/protocol unknown', () => {
  const existing = [{ id: 'gpt-existing', contextWindow: 1000000, vision: true, protocol: 'anthropic', name: 'Existing' }];
  const merged = mergeModelCatalog(existing, [{ id: 'gpt-existing', contextWindow: 42 }, { id: 'unknown' }]);
  assert.deepEqual(merged[0], existing[0]);
  assert.deepEqual(merged[1], { id: 'unknown', name: 'unknown' });
  for (const [id, protocol] of [['gpt-new', 'responses'], ['claude-new', 'anthropic'], ['gemini-new', 'gemini'], ['gpt-new-cc-format', 'anthropic'], ['unknown', undefined]]) assert.equal(inferModelProtocol(id), protocol);
});

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
let plugin;
const slots = [];
let cursor = 0;
const react = {
  useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = initial; return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }]; },
  useRef(initial) { const index = cursor++; if (!(index in slots)) slots[index] = { current: initial }; return slots[index]; },
};
const jsx = (type, props, key) => ({ type, props: props || {}, key });
vm.runInNewContext(source, { window: { __ModuleLoader__: { load: ({ factory }) => { plugin = factory((name) => ({ react, 'react/jsx-runtime': { jsx, jsxs: jsx }, '@deepseek-ai/dsh-client-ui-primitives': {} })[name]); } } } });
const flatten = (node) => node ? [node, ...(Array.isArray(node.props?.children) ? node.props.children : [node.props?.children]).flatMap(flatten)] : [];

test('actual UI refresh retains five selections, multi-select stages arrays and blocks empty enabled set', async () => {
  slots.length = 0;
  const models = Array.from({ length: 5 }, (_, index) => ({ id: `gpt-${index}`, protocol: 'responses', contextWindow: 999, vision: true }));
  const state = { writable: true, models: { text: JSON.stringify(models) }, visibleModels: { text: JSON.stringify(models.map((entry) => entry.id)) } };
  const edits = [];
  const props = { state, actions: { edit(field, value) { edits.push([field, value]); state[field].text = value; } }, remote: { llm: { discoverModels: async (ns, request) => {
    assert.equal(ns, 'llm-anyrouter'); assert.equal(request.provider, 'anyrelay');
    return { ok: true, value: [{ id: 'gemini-new' }, { id: 'unknown' }] };
  } } }, t: (value) => value };
  const render = () => { cursor = 0; return plugin.ModelPicker(props); };
  let tree = render();
  await tree.props.children[0].props.children.props.onClick();
  tree = render();
  assert.equal(edits.length, 0);
  let checks = flatten(tree).filter((node) => node.type === 'input');
  assert.equal(checks.filter((node) => node.props.checked).length, 5);
  assert.equal(checks.length, 7);
  assert.equal(checks[6].props.disabled, true);
  checks[5].props.onChange({ target: { checked: true } });
  assert.equal(JSON.parse(state.visibleModels.text).length, 6);
  assert.equal(JSON.parse(state.models.text)[0].contextWindow, 999);
  for (let index = 0; index < 5; index++) {
    checks = flatten(render()).filter((node) => node.type === 'input');
    checks[index].props.onChange({ target: { checked: false } });
  }
  checks = flatten(render()).filter((node) => node.type === 'input');
  const count = edits.length;
  checks[5].props.onChange({ target: { checked: false } });
  assert.equal(edits.length, count);
  assert.deepEqual(JSON.parse(state.visibleModels.text), ['gemini-new']);
  assert.match(JSON.stringify(render()), /modelsEmpty/);
});

test('configured but disabled models can change protocol without enabling', () => {
  slots.length = 0;
  const state = { writable: true, models: { text: JSON.stringify([{ id: 'gpt-on', protocol: 'responses' }, { id: 'gpt-off', protocol: 'responses' }]) }, visibleModels: { text: '["gpt-on"]' } };
  const props = { state, actions: { edit(field, value) { state[field].text = value; } }, remote: {}, t: (value) => value };
  cursor = 0;
  const selects = flatten(plugin.ModelPicker(props)).filter((node) => node.type === 'select');
  selects[1].props.onChange({ target: { value: 'anthropic' } });
  assert.equal(JSON.parse(state.models.text)[1].protocol, 'anthropic');
  assert.equal(state.visibleModels.text, '["gpt-on"]');
  cursor = 0;
  assert.equal(flatten(plugin.ModelPicker(props)).filter((node) => node.type === 'select')[1].props.value, 'anthropic');
});

test('JSON form fields use real SettingsFormModel set operations', () => {
  const field = plugin.fieldSpec({ path: 'models', kind: 'json' });
  assert.equal(field.field, 'models');
  assert.equal(field.parse('[{"id":"a"}]').kind, 'set');
  assert.equal(field.parse('bad'), undefined);
});
