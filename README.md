# dsh-anyrouter-provider

AnyRouter 的 dsh provider，路由仍为 `anyrelay`。0.2.x 将三协议推理全部交给宿主的 `PiAiAdapter`：GPT → Responses，Claude → Anthropic，Gemini → Google。插件只保留设置、凭据解析、模型发现与多选、Codex 行为提示词和中转必需的 payload 补充；不修改第三方包，不自持 HTTP/SSE 解析器。0.2.1 起 Gemini 走非流式 `generateContent`：中转对该通道的 `streamGenerateContent` 长期不返回数据，而 `generateContent` 稳定应答，因此插件把完成的 JSON 重放为单帧 SSE，交回 SDK 原有解析路径。失败恢复：dsh 的重试复用同一冻结调用，路由坏掉时每次重试都打在同一处（新消息才会重开调用）。插件因此在适配层自带续跑——仅在尚未输出任何内容时，追加一条「继续」追问并重新解析配置重发，默认最多 2 次、间隔 2 秒；已产出内容后不再续跑，避免重复。

中转在 Responses / Messages 流式回答发完终止帧后不关闭连接，客户端等 EOF 会一直挂到自己的超时；插件在传输层读到 `response.completed`/`response.failed`/`response.incomplete` 或 `message_stop` 即结束流，帧边界按 `\n\n` 切分，不解析内容。

## 0.2.0：迁移到内置适配器

```text
AnyRouter settings / credentials / model catalog
  → AnyRouterAdapter.prepareCall() 的不可变配置快照
  → dsh PiAiAdapter（消息转换、图片访问、StreamChunk、持久重放、错误和超时）
  → pi-ai 官方 openaiProvider / anthropicProvider / googleProvider
  → AnyRouter
```

`lib/adapter.js` 使用公开 `ResolvedPiAiProviderProfile` 形状建立 `anyrelay` 混合协议目录，再由 `PiAiAdapter` 驱动官方 provider。provider 的 `stream` / `streamSimple` 保持原始 model、context、options 和调用 receiver，只注入官方 `onPayload` 扩展点。没有全局 fetch 拦截或第三方 dist 补丁。

Responses payload 保留 SDK 生成的 `input` 数组，补充 `store: true`、`stream: true` 和非空 `prompt_cache_key`（使用官方 64 字符限制函数）；移除中转不接受的 `include` 与 `reasoning.summary`。Claude / Gemini payload 不作此补充。工具、历史、签名与事件完全由 SDK 处理，插件不再复制任何 wire/translate 逻辑。

现有配置、provider 名、API 密钥引用、上游模型刷新、多选数组和设置保存协议保持兼容。无需迁移凭据。prepared call 固定模型目录、连接地址、超时、Codex 配置与凭据引用，设置修改只影响下一次调用；凭据实值仍在发请求时通过既有服务解析。

### 实际 API 依据

实现前读取并验证了本机安装的 `@deepseek-ai/dsh-llm-pi-ai` **0.2.2-rc.5** 与 `@earendil-works/pi-ai` **1.6.1**，通过 package-root 公开导出运行：

- dsh：`PiAiAdapter`、`PiAiAdapterOptions`、公开 resolved profile；其 `streamWithSnapshot` 调用 `models.streamSimple`，原生 `toPiContext` / `toStreamChunks` 和版本 2 replay envelope 负责上下文及签名。
- pi-ai：官方 `openaiProvider()` / `anthropicProvider()` / `googleProvider()`、`ProviderStreams.stream/streamSimple`、`StreamOptions.onPayload` 和 `clampOpenAIPromptCacheKey()`。
- 宿主：`registerConfigurableProviders`、`registerModelDiscovery`、`prepareCall`、`resolveImageAttachmentAccess`、`BlockAssembler`、`LlmRuntime` 和真实 AgentLoop。

对应安装源码为 dsh 包内 `node_modules/@deepseek-ai/dsh-llm-pi-ai/src/{adapter,context,stream,replay,provider}.ts`，以及 `node_modules/@earendil-works/pi-ai/dist/{providers,api}`。这些文件只用于核验，没有修改。依赖升级后应重跑真实 SDK 测试；本插件不承诺跨 SDK 版本的私有行为兼容。

### 明确的兼容变化

- 删除 0.1.5 自有解析器的「漏发 `response.output_item.done` 仍恢复工具参数」容错。当前官方 SDK 在只有 `arguments.done` 或 terminal response output 时报告 `PI_AI_ERROR` / `unfinished tool call`，不执行工具。标准 `output_item.done` 可以恢复完整参数。测试保留并验证这三种情况及失败时没有写文件。
- Responses 的 dsh 工具 ID 可包含 `call_id|item_id`；原始 `call_id` 的线级重放与结果配对由 SDK 保证，不自行裁剪。Anthropic 原生认证使用 `x-api-key`，SDK 可以附加 `?beta=true`。
- 系统指令、工具及推理配置的线上布局跟随官方 SDK。当前 Responses SDK 可在 `input` 中使用 `configuration_update` 表达显式推理强度，并采用顶层 `medium`；插件保留该官方形状，不重新拼装。
- 持久重放由 dsh 的版本 2 `pi-ai` envelope 接管。Gemini 的有效 base64 `thoughtSignature` 保留在原始 part 上；无签名、签名不合法或跨模型时的降级服从 SDK。
- `ultra` 仍可作为历史配置值保存，但实际 SDK 没有此档位，因此不再声明为可选能力。默认 `ultra` 回落自动；显式选择未支持档位由宿主 preflight 以 `UNSUPPORTED_REASONING_EFFORT` 阻止，无上游 I/O。
- 错误分类采用内置契约：HTTP 401/403 → `AUTH`、429 → `RATE_LIMIT`、400 → `INVALID_REQUEST`、5xx → `SERVER`。当前 SDK 截断 SSE → `TRANSPORT`，未知错误 → `PI_AI_ERROR`。不将未知错误改成旧 `PROVIDER`，不加入默认重试名单。调用者取消、空结果和超时也服从内置 finish / LlmError 契约。
- 删除插件自己的失败快照目录、图片缓存/占位容错和 SSE 分帧。附件读取、访问权限、大小限制、失败及 replay 降级按内置适配器处理。

## 上游模型刷新与多选

「设置 → AnyRouter → 上游模型」提供「刷新全部模型」，显示上游 `/models` 的全部结果和已有配置。刷新不改变启用选择；勾选多个模型后点击「保存设置」，沿用宿主带版本检查的配置提交，保存原生 `models` / `visibleModels` 数组。界面至少启用一个模型，避免 `visibleModels: []` 表示全部启用的历史歧义。

服务端使用真实 `ctx.llm.registerModelDiscovery` / `remote.llm.discoverModels`，从已保存的连接设置和现有凭据链请求 `/models`，密钥不返回浏览器。连接设置修改后先保存再刷新。发现超时 30 秒，拒绝重定向，失败只返回固定诊断，不泄漏上游正文中的密钥。

GPT 自动映射 Responses；Claude 与 `cc-format` 映射 Anthropic；Gemini 映射 Google；未知名称需要先选择协议。已有名称、上下文容量、vision 与协议不覆盖；新增模型只采用明确披露的元数据，容量未披露时继承 `defaultContextWindow`，不按名称猜 vision。

推理阶段精确匹配官方模型目录时继承其能力与输出上限，并覆写 relay 的地址、输入类型和容量。未知模型不声明推理能力，当前模型描述的输出上限兜底为 128000；配置 `maxOutputTokens > 0` 会覆写，Anthropic 请求默认上限为 `anthropicMaxTokens: 8192`。SDK 还会按上下文空间裁剪输出；上游实际限制仍优先。中转没有公开单价，成本声明为零，不冒用原厂价格。

## Codex 编程模式

默认开启，在 **AnyRouter 带工具的请求**中加入公开 Codex 0.169.0 编程行为的 dsh 适配版。主动实施、修改前读文件、保留用户改动与项目规则、适当验证并简洁汇报；不开新执行器、不增加工具和权限。普通无工具调用沿用宿主指令，关闭模式也保留正常工具调用。

提示词与模型目录的来源和修改说明见 [prompts/README.md](prompts/README.md)，正文见 [prompts/codex-dsh.md](prompts/codex-dsh.md)，公开来源为 OpenAI Codex `rust-v0.169.0`，采用 [Apache-2.0](prompts/LICENSE)。这不是 Codex 运行框架、上下文管理或服务移植。

工具来自当前会话：原生 `read` / `write` / `edit` / `bash`，或 PTC 的 `run_code` 和运行时 SDK；动态指引只引用当前实际提供的工具。会话显式推理选择优先于插件默认；默认档位只对精确匹配且支持该档位的 Responses 模型生效。`auto` 不主动发送档位，具体默认行为跟随 SDK 与上游。更改默认不覆盖会话已保存的显式选择。

```yaml
codexMode: true
defaultReasoningEffort: auto  # 历史值：auto / low / medium / high / xhigh / max / ultra
```

## 配置与凭据

默认端点 `https://anyrouter.top/v1`。三协议 SDK 路径按其实际 append 规则归一化：

```yaml
models:
  - id: gpt-6.1-sol
    protocol: responses  # /v1/responses
  - id: claude-fable-5-2
    protocol: anthropic  # /v1/messages，SDK 可附 beta 查询参数
  - id: gemini-4-neon
    protocol: gemini     # 非流式 /v1beta/models/{id}:generateContent
```

保留自定义路径前缀；Anthropic SDK 自己补 `/v1/messages`，Google SDK 的 base URL 保留 `/v1beta` 并使用空 API version，避免重复路径。未知协议报错，不回退 Responses。

`apiKeyEnv` 默认 `ANY_API_KEY`，解析顺序仍为 **`apiKey` 字面量 → dsh credentials 服务 → 启动环境变量**。只使用这条显式链，不读取 OAuth、厂商环境密钥或独立磁盘凭据。官方 provider auth 使用空的内存 credential store 接收这次请求的显式 key；不建立第二份持久化密钥库。

```yaml
maxRetries: 4
retryableCodes: [EMPTY_RESPONSE, RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT, STREAM_CLOSED]
initialDelayMs: 3000
maxDelayMs: 60000
maxOutputTokens: 0
anthropicMaxTokens: 8192
requestTimeoutMs: 120000
```

重试由 dsh runtime 和插件 `providerRetryPolicy()` 管理，默认指数退避 3 秒到 60 秒。`PI_AI_ERROR` 不在默认列表；历史 profile 自定义重试配置不自动修改。

插件的 `cordis.patch.yml` 提供默认值。设置页保存后，profile 覆盖层是整体替换而不是深合并，后续实际生效的是 profile 配置。本次迁移没有写 profile、部署、重启或修改第三方包。

## 浏览器端设置页

`lib/client.js` 同时注册独立 AnyRouter 设置区与模型 provider 卡片，使用宿主 `SettingsFormModel`。配置修改先暂存，点击保存才提交；恢复默认、放弃更改、失败保留输入及版本冲突处理沿用原有流程。模型多选用 JSON 数组字段暂存，最终仍提交原生数组。

连接地址、Codex 开关、默认推理强度和 API 密钥直接可见；重试次数、延迟、输出上限和超时位于折叠高级区。密钥通过 `remote.credentials.set` 单独保存，成功后清空输入，留空不覆盖。面板覆盖加载、只读、无效输入、未保存、保存中、成功和失败，适配桌面、窄卡片、手机、深色主题、键盘焦点及减少动画偏好。

![AnyRouter 浅色桌面设置页](docs/images/anyrouter-codex-light-desktop.png)

预览使用离线假配置：[深色桌面](docs/images/anyrouter-codex-dark-desktop.png)、[浅色手机](docs/images/anyrouter-codex-light-mobile.png)、[深色手机](docs/images/anyrouter-codex-dark-mobile.png)。设置页需要 `package.json` 的 web client / inject / export 声明，及 Config 可写字段的 `.volatile()` 投影；本次保持原有注册。

## 图片

`models[].vision` 决定是否声明图片输入。图片字节由宿主持久附件服务提供，`resolveImageAttachmentAccess` 执行宿主访问策略。插件的 resolved profile 提供每图 1568² 像素 / 1 MiB、整请求 20 MiB / 50 张的限制，内置适配器决定读取、offload、错误及协议表示。需要附件服务并声明 `vision: true`；不再用自有缓存或失败占位掩盖访问错误。

## 验收

```bash
npm test
# 可指定真实 dsh 包根目录
DSH_SDK_ROOT=/absolute/path/to/dsh npm test
```

SDK 测试通过真实安装包运行，不 stub `PiAiAdapter`、官方 provider、BlockAssembler 或 AgentLoop。仓库独立运行时测试 loader 查找安装路径；未找到 SDK会明确跳过相关测试，不用假实现冒充通过。

`tests/builtin-sdk.test.js` 在本机 HTTP fixtures 上验证三协议真实路由、认证、必需字段、工具结果、持久 replay、Gemini 签名与 functionCall ID、配置快照、401/400/429/503 分类、截断和未知失败。`tests/gemini-nonstream.test.js` 验证路径归一、`alt` 移除、空响应拒绝、非 Gemini 流量透传，并用真实 Google SDK 证明单帧 SSE 能还原文本、`stop` 与用量。`tests/codex-tool-loop.test.js` 保留真实 dsh 原生工具和 PTC 执行：临时目录读写编辑、Bash 验证、宿主拦截写入、并行工具结果、后续轮次、三协议和推理 preflight。旧 parser 专用测试随死模块移除，缺帧差异保留为真实 AgentLoop 行为测试。模型发现、多选、元数据和提示词单元测试继续保留。

2026-11-02 真实上游只读 smoke 使用现有 dsh 密钥，经 stdin 传递而不打印：`gpt-6.1-sol`（maxTokens 512）、`gemini-4-neon`（512）与 Neon SDK 默认上限三次都返回 `OK` / `stop`，无重试；Neon 默认 128000 请求被该次上游接受。这不证明所有模型或渠道可用；Claude 和其他模型本轮没有真实验证，三协议工具往返主要由本机真实 SDK fixtures 验收。手动入口 `tests/live-smoke.js` 不自动读取凭据，不纳入 `npm test`；要求 stdin JSON `{ "config": { ... }, "key": "..." }`。

## 许可证

插件代码使用 [MIT](LICENSE)。派生自公开 OpenAI Codex 的提示词与模型目录使用 [Apache-2.0](prompts/LICENSE)，来源说明见 [prompts/README.md](prompts/README.md)，保留 [NOTICE](prompts/NOTICE)。
