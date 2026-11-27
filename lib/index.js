/** AnyRouter settings and credential registration; inference delegates to dsh's PiAiAdapter. */

import { LlmError, assertUsableApiKey, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment';
import z from '@deepseek-ai/schemastery';
import { AnyRouterAdapter, PROVIDER } from './adapter.js';
import { REASONING_EFFORTS } from './codex.js';
import { discoverUpstreamModels } from './model-discovery.js';

const DEFAULT_API_KEY_ENV = 'ANY_API_KEY';
const DEFAULT_BASE_URL = 'https://anyrouter.top/v1';

/**
 * 配置 schema。
 *
 * 每个可编辑字段都必须 `.volatile()`：设置页的表单是从 schema 里
 * `meta.volatile` 的节点投影出来的，没标的字段既不显示也不可写，
 * 整个 provider 卡片就不会出现在「设置 → 模型」里。
 * `apiKey` 例外 —— 那是组合期写字面量密钥的逃生口，不由界面写。
 */
export const Config = z.object({
  /** 凭据引用名；web 的 Models 页写的就是这个名字。 */
  apiKeyEnv: z.string().role('credential-ref').default(DEFAULT_API_KEY_ENV).volatile(),
  /** 直接写死密钥的逃生口，优先于 apiKeyEnv。 */
  apiKey: z.string().role('secret'),
  baseURL: z.string().default(DEFAULT_BASE_URL).volatile(),
  /** Public Codex behavior adapted to the tools of the active dsh conversation. */
  codexMode: z.boolean().default(true).volatile(),
  /** Used only when the conversation has not explicitly selected an effort. */
  defaultReasoningEffort: z.union(REASONING_EFFORTS).default('auto').volatile(),
  models: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        contextWindow: z.number(),
        /**
         * 该模型走哪条线协议：
         *   responses —— /v1/responses（gpt-6.x 那条）
         *   anthropic —— /v1/messages（claude 那条）
         *   gemini —— /v1beta/models/{model}:streamGenerateContent?alt=sse
         * 统一由 dsh PiAiAdapter 委托对应的官方 SDK 协议。
         */
        protocol: z.string().default('responses'),
        /** 该模型是否吃图片；决定 inputModalities 里报不报 image。 */
        vision: z.boolean().default(false),
      }),
    )
    .default([
      { id: 'gpt-6.1-sol', name: 'gpt-6.1-sol', contextWindow: 200000, protocol: 'responses' },
      { id: 'gpt-6-astra', name: 'gpt-6-astra', contextWindow: 200000, protocol: 'responses' },
    ])
    .volatile(),
  /** 只显示这些模型 id；空数组表示全部显示。 */
  visibleModels: z.array(z.string()).default([]).volatile(),
  defaultContextWindow: z.number().default(200000).volatile(),
  maxOutputTokens: z.number().default(0).volatile(),
  /** anthropic 路径的 max_tokens 兜底（该协议必填）。 */
  anthropicMaxTokens: z.number().default(8192).volatile(),
  requestTimeoutMs: z.number().default(120000).volatile(),
  /**
   * 重试策略。三个数拍平成顶层字段，是因为设置页的表单原语只支持
   * 单层路径，嵌套对象投影不出控件；adapter 负责把它们组装成
   * dsh-llm 的 ResolvedRetryPolicy。
   */
  maxRetries: z.number().default(4).volatile(),
  retryableCodes: z
    .array(z.string())
    .default(['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED'])
    .volatile(),
  initialDelayMs: z.number().default(3000).volatile(),
  maxDelayMs: z.number().default(60000).volatile(),
});

/** volatile 字段在 loader 里是活引用，取值时统一解开。 */
const read = (value) => (value !== null && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value);

/**
 * 把插件配置摊平成适配器要的普通对象。
 * @param config - loader 传入的配置。
 * @returns 扁平的只读设置。
 */
export function plainOptions(config) {
  return {
    apiKeyEnv: read(config.apiKeyEnv) ?? DEFAULT_API_KEY_ENV,
    apiKey: read(config.apiKey),
    baseURL: read(config.baseURL) ?? DEFAULT_BASE_URL,
    codexMode: read(config.codexMode) ?? true,
    defaultReasoningEffort: read(config.defaultReasoningEffort) ?? 'auto',
    models: read(config.models) ?? [],
    visibleModels: read(config.visibleModels) ?? [],
    defaultContextWindow: read(config.defaultContextWindow) ?? 200000,
    maxOutputTokens: read(config.maxOutputTokens) ?? 0,
    anthropicMaxTokens: read(config.anthropicMaxTokens) ?? 8192,
    requestTimeoutMs: read(config.requestTimeoutMs) ?? 120000,
    retry: {
      mode: 'normal',
      maxRetries: read(config.maxRetries) ?? 4,
      retryableCodes:
        read(config.retryableCodes) ?? [
          'EMPTY_RESPONSE',
          'RATE_LIMIT',
          'SERVER',
          'TIMEOUT',
          'TRANSPORT',
          'STREAM_CLOSED',
        ],
      backoff: {
        initialDelayMs: read(config.initialDelayMs) ?? 3000,
        maxDelayMs: read(config.maxDelayMs) ?? 60000,
        jitterRatio: 0.1,
      },
    },
  };
}

export const name = 'llm-anyrouter';
export const inject = ['llm'];

/**
 * 注册 provider 路由与适配器。
 * @param ctx - cordis 上下文。
 * @param config - 插件配置。
 */
export function apply(ctx, config) {
  const options = () => plainOptions(config);

  const resolveApiKey = async (settings = options()) => {
    if (typeof settings.apiKey === 'string' && settings.apiKey.length > 0) {
      return settings.apiKey;
    }
    const ref = credentialRef(settings.apiKeyEnv);
    const credentials = ctx.get('credentials');
    if (credentials !== undefined) {
      const hit = await credentials.resolve(ref);
      if (hit !== undefined && hit.value.length > 0) {
        return assertUsableApiKey(hit.value, name, ref);
      }
    }
    const ambient = launchEnvironmentOf(ctx).get(ref);
    if (ambient !== undefined && ambient.value.length > 0) {
      return assertUsableApiKey(ambient.value, name, ref);
    }
    throw new LlmError(
      `${name}: no API key for provider route "${PROVIDER}"; store ${ref} through the credentials service, or export it in the launching environment`,
      'MISSING_CREDENTIAL',
    );
  };

  const adapter = new AnyRouterAdapter({
    options,
    resolveApiKey,
    providerName: 'AnyRouter',
    // 交给内置适配器读取附件并执行宿主的图片访问策略。
    attachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(
      attachments, (hostPath) => ctx.get('fs')?.processPathFromHostPath(hostPath), ref,
    ),
  });

  ctx.llm.registerConfigurableProviders([
    {
      provider: PROVIDER,
      displayName: 'AnyRouter (native)',
      settingsNs: ctx.fiber.entry?.options.id ?? name,
      settingsPath: [],
    },
  ]);
  ctx.llm.registerAdapter([PROVIDER], adapter);
  ctx.llm.registerModelDiscovery(ctx.fiber.entry?.options.id ?? name, async (_request, signal) => {
    const settings = options();
    return discoverUpstreamModels({ baseURL: settings.baseURL, resolveApiKey, signal, timeoutMs: 30000 });
  });
  console.log(
    `[${name}] registered provider "${PROVIDER}" with models: ${options().models.map((entry) => entry.id).join(', ') || '(none)'}`,
  );
}

export { PROVIDER };
export default { name, inject, apply, Config };
