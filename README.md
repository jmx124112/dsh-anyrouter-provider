# dsh-anyrouter-provider

把 anyrouter.top 这类**只开放 `/v1/responses`** 的中转做成 dsh 的一等 provider。设计参照 `@mars-sea/dsh-commandcode-provider`：自己实现 `LlmAdapter`、自己组装请求体、自己解析 SSE，**不依赖 dsh 内置的 pi-ai 适配器，也不改任何第三方 dist 文件**。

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
retryableCodes: [EMPTY_RESPONSE, RATE_LIMIT, SERVER, TIMEOUT, TRANSPORT, INVALID_REQUEST]
initialDelayMs: 3000     # 指数退避起点
maxDelayMs: 60000        # 退避上限
```

默认 4 次、退避从 3 秒起翻倍到 60 秒封顶。中转的失败多是渠道满载或区域配额打满，几分钟级的窗口，退避太短只是把同样的错误延迟十几秒再报出来。

凭据：`apiKeyEnv` 默认 `ANY_API_KEY`，按「`apiKey` 字面量 → credentials 服务 → 启动环境变量」的顺序解析。

## 浏览器端设置页

`lib/client.js` 是浏览器侧 bundle（`window.__ModuleLoader__.load` 格式，不用构建工具），照 dsh 官方 `dsh-client-ui-settings-agent-loop` 的写法注册到 `settings.section` 槽位，「设置」左侧因此多出 **AnyRouter** 一项。

面板覆盖六项：`baseURL`、`maxRetries`、`initialDelayMs`、`maxDelayMs`、`maxOutputTokens`、`requestTimeoutMs`。写回走 `SettingsFormModel` → `settings.mutate`，与直接改 YAML 等价。

表单只做单层字段：`models`（数组对象）和 `retryableCodes`（数组）留在 YAML 里——设置页的表单原语只投影标量。

`lib/client.js` 的必要条件有两个，缺一个面板就不出现：

1. `package.json` 的 `dsh.client: { platform: "web", inject: [...] }` + `exports["./client"]`；
2. Config schema 里每个可写字段必须 `.volatile()`——设置页是从 `meta.volatile` 节点投影表单的，没标的字段既不显示也不可写。


## 离线验收

`test.mjs` 用本地假上游跑完整链路，不连真实 API：文本流、工具调用流、429 归类、`retry-after` 透出、重试策略取值，共 18 项。

跑法（需要能解析 `@deepseek-ai/dsh-llm`，所以放在 dsh 安装目录下的临时目录里）：

```bash
D=/usr/local/lib/node_modules/@deepseek-ai/dsh/.anyrouter-test
mkdir -p $D && cp lib/{wire,translate,adapter}.js test.mjs $D/
cd $D && node test.mjs
```

## 双协议：responses 与 anthropic

这个中转把模型分属两条线，任何一条都覆盖不全（18 个模型的实测见下），所以 `models[]` 的每一项都带 `protocol`：

```yaml
models:
  - id: gpt-6.1-sol
    protocol: responses      # → POST /v1/responses
  - id: claude-sonnet-4-5-20250929
    protocol: anthropic      # → POST /v1/messages
```

不走同一套实现，是因为两种协议的请求与事件形状完全不同：

| | responses | anthropic |
|---|---|---|
| system | 顶层 `instructions` | 顶层 `system` |
| 工具调用 | 顶层项 `function_call`（`arguments` 是 JSON 串） | assistant content 里的 `tool_use`（`input` 是对象） |
| 工具结果 | 顶层项 `function_call_output` | **user 消息内的 `tool_result`**，多个结果合并进同一条 user |
| 流事件 | `response.output_text.delta` 等 | `message_start` / `content_block_delta` / `message_delta` |
| 必填 | — | `max_tokens`（缺失直接 400） |

两条线最后都翻成同一套 `StreamChunk`，上层无感。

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

`/v1/chat/completions` 对这个中转**完全不存在**，18 个模型全 404。

`503` 是 new-api 的「该模型当前无可用渠道」，不是权限拒绝（权限会回「无权使用该模型」）。所以 claude 那条线是**接通但上游没服务**，渠道恢复后不用改代码就能用。


## 功能对齐（对照 commandcode 插件）

| 能力 | 状态 |
|---|---|
| 双线协议（responses / anthropic） | 有 |
| 图片输入（长边 1568、1MiB 上限、按附件缓存） | 有 |
| 模型能力声明（`inputModalities` / `contextWindow` / 默认输出上限） | 有 |
| 模型可见性过滤（`visibleModels`） | 有 |
| 重试策略由插件自持（`providerRetryPolicy`） | 有 |
| 错误可读化（状态码 → 可操作的解释） | 有 |
| 失败请求快照（`~/.local/state/dsh-anyrouter/`） | 有 |
| 浏览器侧设置页 | 有（6 个字段） |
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

- **图片不发送字节**。`ImageBlock` 只带 attachment id，要拿字节得接 attachment 服务；当前版本把图片替换成占位文本。需要看图的话要补 `imageRequestTarget()` 与字节读取。
- 只实现 responses 协议；`gpt-6-astra-cc-format` 那种走 anthropic `/v1/messages` 的模型不在范围内。
- 未接 `reasoning-delta` 的完整语义（只透传 summary/text delta），思考内容不会进上下文回放——这正是中转要的行为。
