# dsh-anyrouter-provider

把 anyrouter.top 这类分别提供 `/v1/responses` 与 `/v1/messages` 的中转做成 dsh 的一等 provider。设计参照 `@mars-sea/dsh-commandcode-provider`：自己实现 `LlmAdapter`、自己组装请求体、自己解析 SSE，**不依赖 dsh 内置的 pi-ai 适配器，也不改任何第三方 dist 文件**。

## 上游模型刷新与多选（0.1.6）

「设置 → AnyRouter → 上游模型」提供「刷新全部模型」按钮，展示上游 `/models` 的全部模型与已有配置。刷新本身不改变启用选择；已有五个选择或当前其他选择原样保留。勾选多个模型后点击「保存设置」，沿用宿主带版本检查的配置提交，分别保存模型元数据 `models` 和启用目录 `visibleModels`。界面要求至少启用一个模型，避免 `visibleModels: []` 在既有适配器中表示全部启用的歧义。

刷新使用真实 `ctx.llm.registerModelDiscovery` / `remote.llm.discoverModels` 接口，服务端从当前已保存的 `baseURL` 和既有凭据解析链请求 `/models`，不将密钥返回浏览器。修改连接设置或密钥后先保存，再刷新；模型发现超时为 30 秒，拒绝重定向，失败仅返回固定诊断，避免上游错误正文泄漏密钥。

GPT 自动映射 Responses，Claude 与含 `cc-format` 的模型映射 Anthropic，Gemini 映射 Gemini；未知名称先选择协议再勾选。已有名称、上下文容量、vision 与协议保持不变；新增模型仅采用上游明确披露的容量与输入类型，未披露容量继承 `defaultContextWindow`，不按名称猜测 vision。刷新成功、刷新失败、保存中、保存失败及保存成功都有反馈。

本版本自动化覆盖服务端发现、固定错误脱敏、协议映射、五选保持、多选数组暂存、未知协议禁选和禁止清空。未部署或重启宿主，也未对真实 AnyRouter 账号调用上游；真实浏览器与线上回包仍待部署后验证。

## 工具调用修复（0.1.5）

Responses 中转漏发 `response.output_item.done` 时，现在仍保留工具名与原始 `call_id`，并从参数完成事件或最终 response output 恢复完整参数。工具参数的 delta 也保持同一调用 ID；最终完整参数优先于已接收的片段，避免残缺 JSON 被交给执行器。

Anthropic 多轮工具结果分别放回对应轮次，连续或并行结果不会被追加到此前已经发出的消息；失败结果携带 `is_error: true` 并保留可读错误说明。

## Codex 编程模式（0.1.4）

默认开启「Codex 模式」，在 **AnyRouter 带工具的请求**中加入公开 Codex 0.169.0 编程行为的 dsh 适配版：主动处理实施请求、持续完成任务、修改前读取文件、保留项目规则和用户改动、执行适当验证并简洁汇报。提示词来源与修改说明见 [prompts/README.md](prompts/README.md)，适配正文在 [prompts/codex-dsh.md](prompts/codex-dsh.md)，公开来源为 OpenAI Codex 的 `rust-v0.169.0`，采用 [Apache-2.0](prompts/LICENSE)。

工具来自 **当前 dsh 会话**，不另建执行器：标准预设已有 `read` / `write` / `edit`、`glob` / `grep`、`bash` 等；工具调用经 Responses 的 `function_call` 或 Anthropic 的 `tool_use` 返回，dsh 执行后回传结果，模型继续下一步。PTC 预设仍使用其 `run_code` 和运行时 SDK；动态指引只引用本次提供的工具。`apply_patch`、后台任务、提问和子代理等能力取决于当前预设是否提供。

使用方式：在模型选择器选择 **AnyRouter (native)** 的 GPT 模型，使用带工具的会话（例如标准预设），到「设置 → AnyRouter → 编程智能体」调整开关和默认推理强度。普通无工具调用（例如生成会话标题）沿用原有提示词。关闭 Codex 模式后，原有 dsh 工具调用仍正常工作。

```yaml
codexMode: true
defaultReasoningEffort: auto  # auto / low / medium / high / xhigh / max / ultra
```

`auto` 不发送 `reasoning.effort`，由中转采用默认值。公开目录中能精确匹配的 Responses 模型会向 dsh 声明可选档位，因此模型选择器也可以选择推理强度；会话显式选择优先于插件默认。插件默认档位不在该模型目录中时回落为自动；未知模型和 Anthropic 不声明这套推理能力。复杂编程任务可选择 `high`，更高档位是否可用以中转实际支持为准。更改默认值不会覆盖会话已经保存的显式选择。

这是公开静态提示词的适配与现有工具链整合，Codex 的运行框架、上下文管理及可选服务并未随提示词移植，不能保证体验完全相同。其他 provider、全局预设和权限策略由 dsh 原有配置管理。

## 和 dsh-anyrouter-relay 的区别

| | relay（上一个） | 本插件 |
| --- | --- | --- |
| 实现方式 | 启动时改 `@earendil-works/pi-ai` 的 dist | 自持 `LlmAdapter`，走 `ctx.llm.registerAdapter` |
| 请求体字段 | 只能迁就 pi-ai 的 `buildParams`，靠补丁改掉 `store`/`summary`/`include` | 自己拼，想发什么发什么 |
| 升级影响 | dsh 或 pi-ai 升级要重打补丁 | 无，只依赖公开的 `dsh-llm` 接口 |
| 重试次数 | 由 provider 配置驱动，插件插不上手 | `providerRetryPolicy()` 直接返回插件配置里的策略 |

两者可以并存（provider 路由不同：relay 管 `any`，本插件管 `anyrelay`）。原生路径稳定后可以把 relay 停掉。

## 怎么做到的

dsh 的适配器契约只有 `stream()` 是必须实现的，其余方法有默认实现：

```text
StreamChunk = block-start | text-delta | reasoning-delta | tool-call-delta
            | block-end | usage | finish
```

所以整条链路是三步：`wire.js` 把 dsh 的消息/工具转成 Responses 请求体 → `adapter.js` 发 HTTP、解析 SSE → `translate.js` 把事件翻成上面那七种 chunk。

**三个中转特有的约束写在 `wire.js` 里**，这也是当初改 dist 的原因，现在变成普通代码：

- `store: true`（缺失或 false → 中转回 520 空响应）
- 不发 `include: ["reasoning.encrypted_content"]`（发了 → 400 `invalid_encrypted_content`）
- `reasoning` 只给 `effort`，不带 `summary`（带 summary → 400）

## 配置

provider 的端点和模型清单写在 `cordis.patch.yml` 的 `config` 里；重试相关的三个数在顶层：

```yaml
maxRetries: 4            # ← 重试次数
retryableCodes: [EMPTY_RESPONSE, RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT, STREAM_CLOSED]
initialDelayMs: 3000     # 指数退避起点
maxDelayMs: 60000        # 退避上限
```

默认 4 次、退避从 3 秒起翻倍到 60 秒封顶。中转的失败多是渠道满载或区域配额打满，几分钟级的窗口，退避太短只是把同样的错误延迟十几秒再报出来。

凭据：`apiKeyEnv` 默认 `ANY_API_KEY`，按「`apiKey` 字面量 → credentials 服务 → 启动环境变量」的顺序解析。

## 浏览器端设置页

`lib/client.js` 是浏览器侧 bundle（`window.__ModuleLoader__.load` 格式，不用构建工具），同时注册到 `settings.section` 和 `settings.models.provider-card` 槽位，独立 **AnyRouter** 设置页与模型页卡片使用同一套界面。

面板覆盖八项：`baseURL`、`codexMode`、`defaultReasoningEffort`、`maxRetries`、`initialDelayMs`、`maxDelayMs`、`maxOutputTokens`、`requestTimeoutMs`。写回沿用 `SettingsFormModel` 的暂存与带版本检查的配置提交，点击「保存设置」才写入；「恢复默认」暂存清除覆盖值，「放弃更改」撤销草稿。保存失败保留输入，离开面板丢弃配置草稿。

连接地址、编程智能体选项与 API 密钥直接可见，五项请求策略归入默认折叠的「高级选项」。密钥仍通过 `remote.credentials.set` 单独保存；凭据引用默认读取当前 `apiKeyEnv`，密钥保存成功后清空输入，留空不覆盖已有密钥。

视觉使用柔和蓝色 `#4176E6`、白色面板与浅灰背景；宿主的 `body[data-ds-dark-theme]` 切换为炭灰配色。样式仅作用于插件面板。卡片容器窄于 560px 时表单自然改为单列，因此模型页的窄卡片也能适配；加载、不可用、只读、无效输入、未保存、保存中、成功和错误均有明确反馈，并支持键盘焦点与减少动画偏好。

界面预览使用离线假配置与凭据服务，不连接真实中转。

![AnyRouter 浅色桌面设置页](docs/images/anyrouter-codex-light-desktop.png)

更多预览：[深色桌面](docs/images/anyrouter-codex-dark-desktop.png)、[浅色手机](docs/images/anyrouter-codex-light-mobile.png)、[深色手机](docs/images/anyrouter-codex-dark-mobile.png)。

模型多选在 `SettingsFormModel` 中以 JSON 数组字段暂存，最终仍是原生 `models` / `visibleModels` 数组；`retryableCodes` 继续在 YAML 中编辑。

`lib/client.js` 的必要条件有两个，缺一个面板就不出现：

1. `package.json` 的 `dsh.client: { platform: "web", inject: [...] }` + `exports["./client"]`；
2. Config schema 里每个可写字段必须 `.volatile()`——设置页是从 `meta.volatile` 节点投影表单的，没标的字段既不显示也不可写。


## 离线验收

```bash
npm test
```

测试包括 SSE 分帧与错误归类、提示词开启/关闭和无工具调用的作用域、原有系统指令与 schemas 保留、PTC 请求形状、三协议工具结果和推理元数据、Gemini 终止后 usage 与 thoughtSignature 回放。

`tests/codex-tool-loop.test.js` 进一步使用真实 dsh AgentLoop、原生文件/命令工具与 PTC，在临时工作区连接本机假 Responses、Anthropic 和 Gemini 上游，验证连续或并行工具调用、结果回传、文件修改、执行验证命令和权限拒绝后的处理。无需 API key 或真实模型请求；这项集成测试需要本机安装 dsh SDK 和可运行 Bash 的环境。

测试会自动查找本地安装的 dsh SDK，也可通过 `DSH_SDK_ROOT=/absolute/path/to/dsh npm test` 指定 dsh 包根目录。未找到 SDK 时，集成测试会明确跳过，其余离线单元测试仍可运行。

## 原生协议：responses、anthropic 与 gemini

模型按上游支持的协议选择独立实现（历史观测见下），`models[]` 的每一项使用 `protocol` 分流；未知协议显式报错，不回退 Responses：

```yaml
models:
  - id: gpt-6.1-sol
    protocol: responses      # → POST /v1/responses
  - id: claude-sonnet-4-5-20250929
    protocol: anthropic      # → POST /v1/messages
  - id: gemini-4-neon
    protocol: gemini         # → POST /v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse
```

各协议的请求与事件形状不同，原有两条协议的主要差异如下：

| | responses | anthropic |
|---|---|---|
| system | 顶层 `instructions` | 顶层 `system` |
| 工具调用 | 顶层项 `function_call`（`arguments` 是 JSON 串） | assistant content 里的 `tool_use`（`input` 是对象） |
| 工具结果 | 顶层项 `function_call_output` | **user 消息内的 `tool_result`**，多个结果合并进同一条 user |
| 流事件 | `response.output_text.delta` 等 | `message_start` / `content_block_delta` / `message_delta` |
| 必填 | — | `max_tokens`（缺失直接 400） |

Gemini 使用 `contents`、`systemInstruction`、`functionDeclarations`（`parametersJsonSchema`）、`functionCall` 和 `functionResponse`，认证头为 `x-goog-api-key`。默认 `baseURL: https://anyrouter.top/v1` 转成同 origin 的 `/v1beta/models/{model}:streamGenerateContent?alt=sse`；自定义代理路径前缀保留，末尾 `/v1` 或 `/v1beta` 会替换为 `/v1beta`。

Gemini 的文本与 `thought` 映射为 text/reasoning delta，函数映射为工具块；原生调用 ID 与名称配对，无原生 ID 时 dsh 只生成本地 ID。`thoughtSignature` 通过 dsh 的 `finish.replayState` 无损保存并在下一轮回传。重复终止帧只收尾一次，继续读取最终 usage；输出计数包含 candidates 与 thoughts，缓存和 reasoning 单列。截断、过滤及不支持的响应结构显式报错，`MAX_TOKENS` 不派发可能残缺的工具调用。

三条线最后都翻成同一套 `StreamChunk`，上层无感。

**注意配置有两份**：插件自带的 `cordis.patch.yml` 提供默认值；一旦在设置页点过保存，dsh 会把完整 config 写进 profile 的 `~/.dsh/profiles/web/cordis.patch.yml`，而覆盖层是**整体替换**（不是深合并）。所以设置页保存过之后，要改 `models` 得改 profile 那份，改插件目录这份不生效。

## 18 个模型的实测结果（2026-11-02）

`GET /v1/models` 返回 18 个，逐协议实测：

| 模型 | `/v1/responses` | `/v1/messages` | `/v1/chat/completions` |
|---|---|---|---|
| `gpt-6.1-sol` | 有路由，约 25% 随机 400 | — | 404 |
| `gpt-6-astra` | 有路由（500 负载上限） | — | 404 |
| `gpt-6-astra-cc-format` | 400 not implemented | 429 | 404 |
| 12 个 `claude-*` | 404 | 503 / 429 `Service Unavailable` | 404 |
| `gemini-2.5-pro`、`gpt-5-codex` | 404 | 404 | 404 |

在这次观测中，18 个模型的 `/v1/chat/completions` 请求全部返回 404。

当时 `503` 是 new-api 的「该模型当前无可用渠道」，权限拒绝则会回「无权使用该模型」。这说明当时 Claude 请求到达了 `/v1/messages`，但渠道不可用；渠道状态会变化，这张历史表不能代表当前可用性。


## 功能对齐（对照 commandcode 插件）

| 能力 | 状态 |
|---|---|
| 原生三协议（responses / anthropic / gemini） | 有 |
| 图片输入（长边 1568、1MiB 上限、按附件缓存） | 有 |
| 模型能力声明（`inputModalities` / `contextWindow` / 默认输出上限） | 有 |
| 模型可见性过滤（`visibleModels`） | 有 |
| 重试策略由插件自持（`providerRetryPolicy`） | 有 |
| 错误可读化（状态码 → 可操作的解释） | 有 |
| 失败请求快照（`~/.local/state/dsh-anyrouter/`） | 有 |
| 浏览器侧设置页 | 有（8 个字段） |
| Codex 编程行为适配 | 有（AnyRouter 带工具请求，可关闭） |
| 原生 / PTC 工具传输 | 复用当前 dsh 执行器 |
| GPT 推理强度选择 | 有（精确匹配公开目录的 Responses 模型） |
| 账号池 / 登录 / 订阅计划 / 用量查询 | **不适用**：anyrouter 用单一 API key，没有这些体系 |
| 成本计价表 | **不做**：中转无公开单价，估出来的数只会误导 |

## 图片

dsh 的消息里图片只是一枚 `ImageAttachmentRef`，字节在附件服务里。请求前会经
`attachments.readImageRequest(ref, target)` 取**请求版本**——长边压到 1568、
编码字节封顶 1 MiB，与 commandcode 插件同一套参数——然后按协议格式化：

```js
responses  → { type: 'input_image', image_url: 'data:image/png;base64,...' }
anthropic  → { type: 'image', source: { type: 'base64', media_type, data } }
```

同一张图在一次生成里出现多次只读一次（按 `attachmentId` 缓存），最多并发 4 张。
读取失败的那一张退化成占位文本，不会拖垮整轮。

模型是否吃图片由 `models[].vision` 决定，它同时决定 `inputModalities` 里报不报 `image`。

## 已知限制

- 图片需要 dsh 附件服务且模型声明 `vision: true`；不可读取的附件会替换成占位文本。
- 模型和推理档位的实际可用性由中转上游决定；客户端目录不会创建不存在的模型渠道。
- 未接 `reasoning-delta` 的完整语义（只透传 summary/text delta），思考内容不会进上下文回放——这正是中转要的行为。

## 许可证

插件代码使用 [MIT](LICENSE)。`prompts/` 中派生自公开 OpenAI Codex 资源的提示词与模型目录使用 [Apache-2.0](prompts/LICENSE)，来源和修改说明见 [prompts/README.md](prompts/README.md)，并保留上游 [NOTICE](prompts/NOTICE)。
