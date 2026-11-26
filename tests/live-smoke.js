// Manual opt-in smoke: settings and the existing key arrive only through stdin.
import { loadWorkspace, sdkImport } from './sdk-loader.js';
const { AnyRouterAdapter } = await loadWorkspace(new URL('../lib/adapter.js', import.meta.url));
const llm = await sdkImport('@deepseek-ai/dsh-llm');
let raw = ''; for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw); raw = '';
const settings = { ...input.config, defaultReasoningEffort: 'auto', requestTimeoutMs: 45000, retry: { mode: 'normal', maxRetries: 0 }, maxOutputTokens: 0 };
const adapter = new AnyRouterAdapter({ options: () => settings, resolveApiKey: async () => input.key });
for (const [model, maxTokens] of [['gpt-6.1-sol', 512], ['gemini-4-neon', 512], ['gemini-4-neon', undefined]]) {
  const assembler = new llm.BlockAssembler();
  const started = Date.now();
  try {
    for await (const chunk of adapter.stream({ provider: 'anyrelay', model, sessionId: 'anyrouter-builtin-manual-smoke', ...(maxTokens ? { maxTokens } : {}),
      messages: [llm.createUserMessage({ source: { kind: 'human' }, content: [{ type: 'text', text: 'Reply only OK.' }] })] })) assembler.push(chunk);
    console.log(JSON.stringify({ model, requestedMaxTokens: maxTokens ?? 'sdk-default', durationMs: Date.now() - started,
      finish: assembler.finish.kind, failureCode: assembler.finish.failure?.code,
      textBlockCount: assembler.blocks().filter(block => block.type === 'text').length, usage: assembler.usage }));
  } catch (error) { console.log(JSON.stringify({ model, requestedMaxTokens: maxTokens ?? 'sdk-default', durationMs: Date.now() - started, thrownCode: error.code ?? 'UNKNOWN' })); }
}
