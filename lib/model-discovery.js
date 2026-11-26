// Discovery returns only explicit upstream metadata, never credentials or guessed capacities.
export async function discoverUpstreamModels({ baseURL, resolveApiKey, signal, timeoutMs = 120000, fetchImpl = fetch }) {
  try {
    const endpoint = new URL(baseURL);
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) throw new Error();
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/models';
    endpoint.search = '';
    endpoint.hash = '';
    const key = await resolveApiKey();
    const timeout = AbortSignal.timeout(Math.max(1, timeoutMs));
    const response = await fetchImpl(endpoint.href, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: 'error',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    const entries = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : undefined;
    if (!entries) throw new Error();
    const seen = new Set();
    return entries.flatMap((entry) => {
      const id = typeof entry === 'string' ? entry : entry?.id;
      if (typeof id !== 'string' || !id.trim() || seen.has(id)) return [];
      seen.add(id);
      return [{ id,
        ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
        ...(Number.isFinite(entry.contextWindow) && entry.contextWindow > 0 ? { contextWindow: entry.contextWindow } : {}),
        ...(Array.isArray(entry.inputModalities) && entry.inputModalities.every((value) => ['text', 'image', 'audio', 'video'].includes(value)) ? { inputModalities: entry.inputModalities } : {}),
      }];
    });
  } catch {
    // Upstream bodies and network errors can contain secrets; expose a fixed diagnostic.
    throw new Error('AnyRouter: model refresh failed; check the saved credential, endpoint and upstream availability.');
  }
}

export function inferModelProtocol(id) {
  if (/cc-format/i.test(id)) return 'anthropic';
  if (/^gpt(?:-|\d)/i.test(id)) return 'responses';
  if (/^claude(?:-|\d)/i.test(id)) return 'anthropic';
  if (/^gemini(?:-|\d)/i.test(id)) return 'gemini';
  return undefined;
}

export function mergeModelCatalog(configured, discovered) {
  const models = new Map(configured.map((entry) => [entry.id, { ...entry }]));
  for (const entry of discovered) {
    const existing = models.get(entry.id);
    if (existing) continue;
    const protocol = inferModelProtocol(entry.id);
    models.set(entry.id, { id: entry.id, name: entry.name ?? entry.id,
      ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
      ...(entry.inputModalities === undefined ? {} : { vision: entry.inputModalities.includes('image') }),
      ...(protocol ? { protocol } : {}),
    });
  }
  return [...models.values()];
}
