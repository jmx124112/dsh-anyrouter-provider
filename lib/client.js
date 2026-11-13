window.__ModuleLoader__.load({
	id: "dsh-anyrouter-provider",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react_jsx_runtime = require("react/jsx-runtime");
		let primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		const jsx = react_jsx_runtime.jsx;
		const react = require("react");

		function CredentialEditor(props) {
			const [key, setKey] = react.useState("");
			const [ref, setRef] = react.useState("ANY_API_KEY");
			const [busy, setBusy] = react.useState(false);
			const [notice, setNotice] = react.useState("");
			async function save() {
				setBusy(true);
				try {
					const result = await props.remote.credentials.set(ref.trim(), key.trim());
					if (!result.ok) throw new Error(result.error.message);
					setKey("");
					setNotice("密钥已保存，沿用该凭据引用的请求会读取新值。");
				} catch (error) { setNotice(error.message); }
				finally { setBusy(false); }
			}
			return jsx("div", { children: [
				jsx("label", { children: "API Key" }),
				jsx("input", { type: "password", autoComplete: "new-password", value: key,
					placeholder: "填写新密钥；已存密钥不回显", disabled: busy,
					onChange: (event) => setKey(event.target.value), style: { width: "100%", padding: "10px", boxSizing: "border-box" } }),
				jsx("label", { children: "凭据引用（须与 apiKeyEnv 一致）" }),
				jsx("input", { value: ref, disabled: busy, onChange: (event) => setRef(event.target.value) }),
				jsx("button", { type: "button", disabled: busy || !key.trim() || !ref.trim(), onClick: save,
					children: busy ? "保存中…" : "保存密钥" }),
				jsx("p", { role: "status", children: notice })
			] });
		}

		/** 本插件在浏览器侧的词典命名空间。 */
		const NS = "settings.anyrouter";
		/** Host 侧设置命名空间，等于插件 entry id。 */
		const SETTINGS_NS = "llm-anyrouter";

		/** 表单承载的字段，顺序即渲染顺序。 */
		const FIELDS = [
			{ path: "baseURL", kind: "text", label: "baseURL", hint: "baseURLHint" },
			{ path: "maxRetries", kind: "number", label: "maxRetries", hint: "maxRetriesHint" },
			{ path: "initialDelayMs", kind: "number", label: "initialDelayMs", hint: "backoffHint" },
			{ path: "maxDelayMs", kind: "number", label: "maxDelayMs" },
			{ path: "maxOutputTokens", kind: "number", label: "maxOutputTokens", hint: "maxOutputTokensHint" },
			{ path: "requestTimeoutMs", kind: "number", label: "requestTimeoutMs" }
		];

		const zh = {
			nav: "AnyRouter",
			title: "AnyRouter",
			description: "只开放 /v1/responses 的中转：端点、重试与超时都在这里改。",
			baseURL: "接口地址",
			baseURLHint: "形如 https://anyrouter.top/v1，插件会在其后拼接 /responses。",
			maxRetries: "重试次数",
			maxRetriesHint: "同一请求最多重试几次。中转多在渠道满载或限流，次数过多只是把同一个错误延迟一遍。",
			initialDelayMs: "首次退避（毫秒）",
			backoffHint: "指数退避：首次等待后逐次翻倍，直到上限。",
			maxDelayMs: "退避上限（毫秒）",
			maxOutputTokens: "最大输出 token",
			maxOutputTokensHint: "0 表示不限制，交给模型默认值。",
			requestTimeoutMs: "请求超时（毫秒）",
			overridden: "已覆盖",
			reset: "恢复默认",
			readOnly: "本部署的设置为只读。",
			unavailable: "该插件当前未加载，暂时无法配置。",
			save: "保存",
			saving: "保存中…",
			saveFailed: "本部署没有接受这些值，已保留供你修改。",
			invalidNumber: "请填数字；留空表示使用默认值。"
		};

		const en = {
			nav: "AnyRouter",
			title: "AnyRouter",
			description: "Endpoint, retries and timeouts for a relay that only serves /v1/responses.",
			baseURL: "Endpoint",
			baseURLHint: "Like https://anyrouter.top/v1; the plugin appends /responses.",
			maxRetries: "Retry attempts",
			maxRetriesHint: "How many times one request may be retried. The relay is usually saturated or rate-limited, so extra attempts only replay the same failure later.",
			initialDelayMs: "First backoff (ms)",
			backoffHint: "Exponential: the wait doubles each attempt up to the cap.",
			maxDelayMs: "Backoff cap (ms)",
			maxOutputTokens: "Max output tokens",
			maxOutputTokensHint: "0 leaves the model default.",
			requestTimeoutMs: "Request timeout (ms)",
			overridden: "Overridden",
			reset: "Reset to default",
			readOnly: "This deployment stores settings read-only.",
			unavailable: "This plugin is not loaded, so it cannot be configured right now.",
			save: "Save",
			saving: "Saving…",
			saveFailed: "The deployment did not accept these values; they were left for you to correct.",
			invalidNumber: "Enter a number, or leave blank to use the default."
		};

		/** 组装 SettingsForm 需要的标签集合。 */
		function formLabels(t) {
			return {
				overridden: t("overridden"),
				reset: t("reset"),
				readOnly: t("readOnly"),
				unavailable: t("unavailable"),
				saveFailed: t("saveFailed"),
				save: t("save"),
				saving: t("saving")
			};
		}

		/** 一个字段节点。 */
		function fieldNode(t, props, state, spec) {
			const snapshot = state[spec.path] || {};
			const node = {
				id: "anyrouter-" + spec.path,
				label: t(spec.label),
				overriddenLabel: t("overridden"),
				resetLabel: t("reset"),
				invalidLabel: t("invalidNumber"),
				numeric: spec.kind === "number",
				disabled: !state.writable,
				onEdit: (text) => props.edit(spec.path, text),
				onReset: () => props.resetField(spec.path)
			};
			if (spec.hint) node.hint = t(spec.hint);
			Object.assign(node, snapshot);
			return jsx(primitives.SettingsValueField, node);
		}

		/** 设置页里的一块表单。 */
		function AnyRouterSection(props) {
			const t = props.t;
			const state = props.useAnyRouterForm((snapshot) => snapshot);
			if (!state || state.status === "unavailable") {
				return jsx("p", null, t("unavailable"));
			}
			return jsx(primitives.SettingsForm, {
				labels: formLabels(t),
				state,
				onSave: props.save,
				onDiscard: props.discard,
				children: [jsx(CredentialEditor, { remote: props.remote }), ...FIELDS.map((spec) => fieldNode(t, props, state, spec))]
			});
		}

		/** 把 `llm-anyrouter` 命名空间桥接到一张表单上。 */
		class AnyRouterFormController {
			constructor(scope) {
				this.form = new primitives.SettingsFormModel(
					scope,
					FIELDS.map((spec) =>
						spec.kind === "number"
							? primitives.settingsNumberField(spec.path)
							: primitives.settingsTextField(spec.path)
					)
				);
				this.store = this.form.bind(() => this.projection());
			}

			projection() {
				const out = Object.assign({}, this.form.shell());
				for (const spec of FIELDS) out[spec.path] = this.form.field(spec.path);
				return out;
			}

			inject() {
				return Object.assign({ hooks: { anyRouterForm: this.store } }, this.form.actions());
			}

			dispose() {
				this.form.dispose();
			}
		}

		const inject = ["slots", "locale", "remote", "remote.credentials", "configForms"];

		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			const remote = { credentials: ctx.remote.credentials };
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-anyrouter-provider: dictionaries");

			const controller = new AnyRouterFormController(ctx.configForms.get(SETTINGS_NS));
			ctx.effect(() => () => controller.dispose(), "dsh-anyrouter-provider: form subscription");

			ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NS], () =>
				ctx.slots.inject("settings.models.provider-card", () => ctx.slots.register(
					{ name: "settings.models.provider-card", key: SETTINGS_NS,
						inject: () => Object.assign({ t, remote }, controller.inject()) },
					AnyRouterSection
				))
			), "dsh-anyrouter-provider: provider card");

			ctx.effect(
				() =>
					ctx.configForms.whileServed([SETTINGS_NS], () =>
						ctx.slots.inject("settings.section", () =>
							ctx.slots.register(
								{
									name: "settings.section",
									id: "anyrouter",
									order: 41,
									label: () => t("nav"),
									locale: NS,
									inject: () => Object.assign({ t, remote }, controller.inject())
								},
								AnyRouterSection
							)
						)
					),
				"dsh-anyrouter-provider: settings section"
			);
		}

		exports.NS = NS;
		exports.SETTINGS_NS = SETTINGS_NS;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
