/**
 * Public Codex behavior adapted to the dsh runtime.
 *
 * The host still owns tool availability, execution, approvals and project
 * instructions. This adapter contributes guidance to tool-enabled calls only;
 * title generation and other calls without tools retain their original prompt.
 */

import { readFileSync } from 'node:fs';

const prompt = readFileSync(new URL('../prompts/codex-dsh.md', import.meta.url), 'utf8').trim();
const catalog = JSON.parse(readFileSync(new URL('../prompts/model-reasoning.json', import.meta.url), 'utf8'));

export const REASONING_EFFORTS = ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

const effortNames = {
  low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
};

/**
 * Expose only exact model IDs from the public catalog, on the Responses route.
 * `auto` is a local settings value, never an upstream reasoning identifier.
 * A configured default outside a model's levels falls back to upstream auto;
 * the SDK continues to reject unsupported explicit conversation selections.
 */
export function reasoningMetadata(model, protocol, defaultEffort = 'auto') {
  const known = Object.hasOwn(catalog.models, model) ? catalog.models[model] : undefined;
  if ((protocol !== undefined && protocol !== 'responses') || known === undefined) return undefined;
  const efforts = known.efforts.map((id) => ({ id, name: effortNames[id] ?? id }));
  return {
    efforts,
    ...(known.efforts.includes(defaultEffort) ? { defaultEffort } : {}),
  };
}

/** Describe only tools that the active dsh executor has actually supplied. */
function runtimeGuidance(tools) {
  const available = new Map(tools.filter((tool) => tool?.name).map((tool) => [tool.name, tool]));
  const parts = [
    '## Current dsh tool runtime',
    'Use the supplied function schemas and runtime instructions as the source of truth for tool names, arguments, execution and permissions. A tool mentioned in general guidance is available only when supplied by this runtime. Do not invent Codex tool namespaces or bypass the host executor.',
    `Available function names: ${[...available.keys()].join(', ')}.`,
  ];

  if (available.has('run_code')) {
    parts.push('run_code is the dsh programmatic tool transport. Follow its supplied SDK and runtime instructions to call the available tools. Do not assume another client\'s JavaScript globals, modules, filesystem, network or functions.exec interface.');
  }
  if (available.has('read') || available.has('edit') || available.has('write')) {
    parts.push('Read the relevant existing files before editing. Use edit for focused replacements and write for new files when those tools are supplied. Preserve unrelated user changes and follow each tool\'s actual schema.');
  }
  if (available.get('apply_patch')?.parameters?.properties?.input !== undefined) {
    parts.push('The supplied apply_patch function takes a JSON object with an input string containing the patch. It is not a freeform tool call.');
  }
  if (available.has('glob') || available.has('grep')) {
    parts.push('Use the supplied glob and grep tools to locate files and search contents. When using a command tool for repository searches, prefer rg when available.');
  }
  if (available.has('bash') || available.has('pwsh')) {
    parts.push('Use the supplied command tool for commands and relevant verification. Use only the working-directory, timeout, background and permission fields supported by its current schema; different dsh presets expose different command interfaces.');
  }
  if (available.has('job_output')) {
    parts.push('When a tool starts a background job, collect its result with the supplied job_output tool before relying on completion. Run dependent commands after their prerequisites have finished.');
  }
  if (available.has('ask_user_question')) {
    parts.push('Use ask_user_question for genuinely missing information when needed. Routine reversible work already authorized by the user should continue without repeated confirmation. Follow the host\'s actual approval policy for actions that require approval.');
  }
  if (available.has('todo_write')) {
    parts.push('Use todo_write for a short, current plan when the task has several substantial steps; avoid plans for trivial changes.');
  }
  return parts.join('\n\n');
}

/** Add the adapted behavior without mutating the host's messages or tool list. */
export function codexRequestOptions(options, enabled = true) {
  if (enabled === false || !Array.isArray(options.tools) || options.tools.length === 0) return options;
  const parts = [prompt, runtimeGuidance(options.tools)];
  if (typeof options.system === 'string' && options.system.trim().length > 0) {
    parts.push('## dsh runtime instructions\n\n' + options.system);
  }
  return { ...options, system: parts.join('\n\n') };
}
