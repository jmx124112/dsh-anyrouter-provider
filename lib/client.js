window.__ModuleLoader__.load({
	id: "dsh-anyrouter-provider",
	factory: (require) => {
		const react = require("react");
		const { jsx, jsxs } = require("react/jsx-runtime");
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		const NS = "settings.anyrouter";
		const SETTINGS_NS = "llm-anyrouter";

		// All styles stay inside the plugin's two settings slots.
		const STYLES = `
.anyrouter-settings {
  --ar-primary: #4176E6; --ar-primary-hover: #3567d3;
  --ar-bg: #f6f7f9; --ar-panel: #fff; --ar-input: #fff;
  --ar-text: #252b36; --ar-secondary: #626b7a; --ar-muted: #727b89;
  --ar-border: #e3e6ec; --ar-hover: #f1f4f9; --ar-blue-bg: #edf3ff; --ar-blue-text: #3567c9;
  --ar-success-bg: #eef8f3; --ar-success: #287653;
  --ar-error-bg: #fff1f0; --ar-error: #b43d3d;
  --ar-warning-bg: #fff7e8; --ar-warning: #91641c;
  width: 100%; max-width: 880px; min-width: 0; margin: 0 auto;
  color: var(--ar-text); font: 14px/1.6 var(--dsh-font-family-text, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif);
  container-type: inline-size; color-scheme: light;
}
body[data-ds-dark-theme] .anyrouter-settings,
[data-theme="dark"] .anyrouter-settings,
.dark .anyrouter-settings {
  --ar-bg: #22252b; --ar-panel: #2a2e35; --ar-input: #24282f;
  --ar-text: #edf0f5; --ar-secondary: #b2bac7; --ar-muted: #9ba5b5;
  --ar-border: #3c424c; --ar-hover: #343a44; --ar-blue-bg: #2b3955; --ar-blue-text: #a0bdff;
  --ar-success-bg: #253d33; --ar-success: #8cd4ad;
  --ar-error-bg: #462d30; --ar-error: #ffabaa;
  --ar-warning-bg: #443b29; --ar-warning: #e9c583;
  color-scheme: dark;
}
.anyrouter-settings *, .anyrouter-settings *::before, .anyrouter-settings *::after { box-sizing: border-box; }
.anyrouter-settings :is(h2,h3,p) { margin: 0; }
.anyrouter-settings :is(button,input,select) { font: inherit; }
.anyrouter-settings button { cursor: pointer; }
.anyrouter-settings :is(button,input,select,summary) { transition: background-color 180ms, border-color 180ms, color 180ms, box-shadow 180ms; }
.anyrouter-settings :is(button,input,select,summary):focus-visible { outline: 3px solid var(--ar-primary); outline-offset: 3px; }
.anyrouter-settings :is(button,input,select):disabled { cursor: not-allowed; opacity: .5; }
.anyrouter-settings .ar-icon { width: 20px; height: 20px; flex: 0 0 auto; }
.anyrouter-settings .ar-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 24px; margin-bottom: 24px; }
.anyrouter-settings .ar-heading { display: flex; align-items: center; gap: 16px; }
.anyrouter-settings .ar-logo { display: grid; place-items: center; width: 48px; height: 48px; border: 1px solid var(--ar-border); border-radius: 12px; background: var(--ar-panel); color: var(--ar-primary); }
.anyrouter-settings .ar-logo .ar-icon { width: 24px; height: 24px; }
.anyrouter-settings .ar-title { font-size: 26px; line-height: 1.3; font-weight: 650; letter-spacing: -.5px; }
.anyrouter-settings .ar-description { color: var(--ar-secondary); margin-top: 8px; font-size: 14px; }
.anyrouter-settings .ar-status { display: inline-flex; align-items: center; gap: 8px; border-radius: 8px; padding: 4px 10px; font-size: 12px; line-height: 20px; white-space: nowrap; background: var(--ar-bg); color: var(--ar-secondary); }
.anyrouter-settings .ar-status::before { content: ""; width: 6px; height: 6px; background: currentColor; border-radius: 50%; flex-shrink: 0; }
.anyrouter-settings .ar-status--blue { background: var(--ar-blue-bg); color: var(--ar-blue-text); }
.anyrouter-settings .ar-status--success { background: var(--ar-success-bg); color: var(--ar-success); }
.anyrouter-settings .ar-status--warning { background: var(--ar-warning-bg); color: var(--ar-warning); }
.anyrouter-settings .ar-stack { display: flex; flex-direction: column; gap: 16px; }
.anyrouter-settings .ar-card { background: var(--ar-panel); border: 1px solid var(--ar-border); border-radius: 14px; box-shadow: 0 1px 2px rgb(0 0 0 / 2%); overflow: hidden; }
.anyrouter-settings .ar-card-body { padding: 24px; }
.anyrouter-settings .ar-card-heading { display: flex; align-items: center; gap: 12px; margin-bottom: 24px; }
.anyrouter-settings .ar-card-heading > .ar-icon { color: var(--ar-secondary); }
.anyrouter-settings .ar-card-heading-copy { min-width: 0; flex: 1; }
.anyrouter-settings .ar-card-title { font-size: 15px; font-weight: 600; line-height: 24px; }
.anyrouter-settings .ar-caption { font-size: 13px; color: var(--ar-secondary); line-height: 20px; margin-top: 4px; }
.anyrouter-settings .ar-protocols { display: flex; flex-wrap: wrap; gap: 8px; margin-left: auto; }
.anyrouter-settings .ar-tag { display: inline-flex; align-items: center; border: 1px solid var(--ar-border); background: var(--ar-bg); border-radius: 6px; padding: 2px 8px; font-size: 12px; color: var(--ar-secondary); line-height: 20px; }
.anyrouter-settings .ar-grid { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); gap: 24px; }
.anyrouter-settings .ar-field { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.anyrouter-settings .ar-field-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 24px; }
.anyrouter-settings .ar-label { font-size: 14px; font-weight: 500; }
.anyrouter-settings .ar-field-actions { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-left: auto; }
.anyrouter-settings .ar-field-actions .ar-tag { font-size: 11px; padding: 0 6px; }
.anyrouter-settings .ar-input { width: 100%; min-width: 0; height: 44px; padding: 10px 12px; border: 1px solid var(--ar-border); border-radius: 9px; background: var(--ar-input); color: var(--ar-text); font-size: 14px; }
.anyrouter-settings .ar-input::placeholder { color: var(--ar-muted); }
.anyrouter-settings .ar-input:focus { border-color: var(--ar-primary); }
.anyrouter-settings .ar-input[aria-invalid="true"] { border-color: var(--ar-error); }
.anyrouter-settings .ar-select-wrap { position: relative; }
.anyrouter-settings .ar-select { appearance: none; padding-right: 40px; cursor: pointer; }
.anyrouter-settings .ar-select-chevron { position: absolute; top: 12px; right: 12px; color: var(--ar-secondary); pointer-events: none; }
.anyrouter-settings .ar-select option { background: var(--ar-input); color: var(--ar-text); }
.anyrouter-settings .ar-toggle-row { display: flex; align-items: center; gap: 12px; min-height: 44px; }
.anyrouter-settings .ar-switch { position: relative; display: inline-flex; align-items: center; flex: 0 0 auto; width: 52px; height: 44px; padding: 0 4px; border: 0; border-radius: 9px; background: transparent; }
.anyrouter-settings .ar-switch::before { content: ""; position: absolute; inset: 9px 0; border-radius: 999px; background: var(--ar-secondary); transition: background-color 180ms; }
.anyrouter-settings .ar-switch[aria-checked="true"]::before { background: var(--ar-primary); }
.anyrouter-settings .ar-switch-thumb { position: relative; width: 20px; height: 20px; border-radius: 50%; background: #fff; transition: transform 180ms; }
.anyrouter-settings .ar-switch[aria-checked="true"] .ar-switch-thumb { transform: translateX(24px); }
.anyrouter-settings .ar-switch-state { color: var(--ar-secondary); font-size: 13px; }
.anyrouter-settings .ar-agent-note { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--ar-border); }
.anyrouter-settings .ar-hint { color: var(--ar-secondary); font-size: 12px; line-height: 20px; overflow-wrap: anywhere; }
.anyrouter-settings .ar-error-text { color: var(--ar-error); }
.anyrouter-settings .ar-text-button { border: 0; background: transparent; color: var(--ar-blue-text); padding: 2px 4px; border-radius: 6px; font-size: 12px; }
.anyrouter-settings .ar-button { display: inline-flex; justify-content: center; align-items: center; gap: 8px; min-height: 40px; padding: 8px 16px; border: 1px solid var(--ar-border); border-radius: 9px; background: var(--ar-panel); color: var(--ar-text); font-weight: 500; white-space: nowrap; }
.anyrouter-settings .ar-button--primary { background: var(--ar-primary); border-color: var(--ar-primary); color: #fff; }
.anyrouter-settings .ar-button .ar-icon { width: 16px; height: 16px; }
.anyrouter-settings .ar-credential-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; margin-top: 24px; }
.anyrouter-settings .ar-security-note { display: flex; align-items: center; gap: 8px; color: var(--ar-secondary); font-size: 12px; }
.anyrouter-settings .ar-security-note .ar-icon { width: 16px; height: 16px; }
.anyrouter-settings .ar-notice { display: flex; align-items: flex-start; gap: 8px; padding: 12px 16px; border: 1px solid var(--ar-border); border-radius: 9px; background: var(--ar-bg); color: var(--ar-secondary); font-size: 13px; overflow-wrap: anywhere; }
.anyrouter-settings .ar-notice .ar-icon { width: 18px; height: 18px; margin-top: 1px; }
.anyrouter-settings .ar-notice--success { color: var(--ar-success); background: var(--ar-success-bg); border-color: transparent; }
.anyrouter-settings .ar-notice--error { color: var(--ar-error); background: var(--ar-error-bg); border-color: transparent; }
.anyrouter-settings .ar-credential-notice { margin-top: 16px; }
.anyrouter-settings .ar-disclosure > summary { display: flex; align-items: center; gap: 12px; padding: 20px 24px; cursor: pointer; list-style: none; }
.anyrouter-settings .ar-disclosure > summary::-webkit-details-marker { display: none; }
.anyrouter-settings .ar-disclosure > summary > .ar-icon { color: var(--ar-secondary); }
.anyrouter-settings .ar-disclosure .ar-chevron { margin-left: auto; transition: transform 180ms; }
.anyrouter-settings .ar-disclosure[open] .ar-chevron { transform: rotate(180deg); }
.anyrouter-settings .ar-disclosure[open] > summary { border-bottom: 1px solid var(--ar-border); }
.anyrouter-settings .ar-disclosure-note { margin-top: 24px; padding-top: 16px; border-top: 1px solid var(--ar-border); }
.anyrouter-settings .ar-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 16px; padding: 16px 0 8px; }
.anyrouter-settings .ar-footer-message { display: flex; align-items: center; gap: 8px; color: var(--ar-secondary); font-size: 13px; }
.anyrouter-settings .ar-footer-message .ar-icon { width: 16px; height: 16px; }
.anyrouter-settings .ar-footer-actions { display: flex; gap: 8px; }
.anyrouter-settings .ar-empty { display: flex; flex-direction: column; align-items: center; text-align: center; padding: 48px 24px; gap: 12px; }
.anyrouter-settings .ar-empty > .ar-icon { width: 32px; height: 32px; color: var(--ar-muted); }
.anyrouter-settings .ar-spinner { animation: ar-spin 1s linear infinite; }
.anyrouter-settings .ar-skeleton { height: 44px; border-radius: 9px; background: var(--ar-bg); animation: ar-pulse 1.5s ease-in-out infinite; }
.anyrouter-settings .ar-skeleton-label { width: 96px; height: 16px; margin-bottom: 8px; }
@keyframes ar-spin { to { transform: rotate(360deg); } }
@keyframes ar-pulse { 50% { opacity: .45; } }
@media (hover: hover) {
  .anyrouter-settings .ar-input:hover:not(:disabled) { border-color: var(--ar-muted); }
  .anyrouter-settings .ar-input:focus:hover { border-color: var(--ar-primary); }
  .anyrouter-settings .ar-input[aria-invalid="true"]:hover:not(:disabled) { border-color: var(--ar-error); }
  .anyrouter-settings .ar-switch[aria-checked="true"]:hover:not(:disabled)::before { background: var(--ar-primary-hover); }
  .anyrouter-settings :is(.ar-text-button,.ar-button,.ar-disclosure > summary):hover:not(:disabled) { background: var(--ar-hover); }
  .anyrouter-settings .ar-button--primary:hover:not(:disabled) { background: var(--ar-primary-hover); border-color: var(--ar-primary-hover); }
}
@container (max-width: 560px) {
  .anyrouter-settings .ar-grid { grid-template-columns: minmax(0,1fr); gap: 24px; }
  .anyrouter-settings .ar-card-body { padding: 16px; }
  .anyrouter-settings .ar-disclosure > summary { padding: 16px; }
  .anyrouter-settings .ar-header { flex-wrap: wrap; gap: 12px; }
  .anyrouter-settings .ar-header > .ar-status { max-width: 100%; white-space: normal; }
  .anyrouter-settings .ar-card-heading { flex-wrap: wrap; gap: 8px; }
  .anyrouter-settings .ar-protocols { width: 100%; margin: 8px 0 0 32px; }
  .anyrouter-settings .ar-footer-actions { width: 100%; }
  .anyrouter-settings .ar-footer-actions .ar-button { flex: 1; min-width: 0; white-space: normal; }
  .anyrouter-settings .ar-credential-footer .ar-button { width: 100%; }
  .anyrouter-settings .ar-title { font-size: 24px; }
}
@media (prefers-reduced-motion: reduce) {
  .anyrouter-settings *, .anyrouter-settings *::before, .anyrouter-settings *::after { animation: none !important; transition: none !important; }
}
`;

		const REASONING_EFFORTS = ["auto", "low", "medium", "high", "xhigh", "max", "ultra"];
		const FIELD_GROUPS = {
			connection: [{ path: "baseURL", kind: "text", hint: "baseURLHint", placeholder: "https://anyrouter.top/v1" }],
			agent: [
				{ path: "codexMode", kind: "boolean", hint: "codexModeHint", defaultValue: true },
				{ path: "defaultReasoningEffort", kind: "enum", hint: "defaultReasoningEffortHint", defaultValue: "auto", choices: REASONING_EFFORTS }
			],
			advanced: [
				{ path: "maxRetries", kind: "number", hint: "maxRetriesHint" },
				{ path: "initialDelayMs", kind: "number", hint: "backoffHint" },
				{ path: "maxDelayMs", kind: "number", hint: "maxDelayMsHint" },
				{ path: "maxOutputTokens", kind: "number", hint: "maxOutputTokensHint" },
				{ path: "requestTimeoutMs", kind: "number", hint: "requestTimeoutMsHint" }
			]
		};
		const FIELDS = [...Object.values(FIELD_GROUPS).flat(), { path: "models", kind: "json" }, { path: "visibleModels", kind: "json" }];
		function inferModelProtocol(id) {
			if (/cc-format/i.test(id)) return "anthropic";
			if (/^gpt(?:-|\d)/i.test(id)) return "responses";
			if (/^claude(?:-|\d)/i.test(id)) return "anthropic";
			if (/^gemini(?:-|\d)/i.test(id)) return "gemini";
		}
		function modelValues(state) {
			try { return { models: JSON.parse(state.models?.text || "[]"), visible: JSON.parse(state.visibleModels?.text || "[]") }; }
			catch { return { models: [], visible: [] }; }
		}
		function fieldSpec(spec) {
			if (spec.kind === "json") return { field: spec.path, format: (value) => JSON.stringify(value || []), parse: (text) => {
				try { const value = JSON.parse(text); return Array.isArray(value) ? { kind: "set", value } : undefined; } catch { return undefined; }
			} };
			if (spec.kind === "boolean") return {
				field: spec.path,
				format: (value) => String(typeof value === "boolean" ? value : spec.defaultValue),
				parse: (text) => text === "true" || text === "false" ? { kind: "set", value: text === "true" } : undefined
			};
			if (spec.kind === "enum") return {
				field: spec.path,
				format: (value) => spec.choices.includes(value) ? value : spec.defaultValue,
				parse: (text) => spec.choices.includes(text) ? { kind: "set", value: text } : undefined
			};
			return spec.kind === "number" ? primitives.settingsNumberField(spec.path) : primitives.settingsTextField(spec.path);
		}

		const zh = {
			nav: "AnyRouter", title: "AnyRouter", description: "管理模型中转的连接、编程智能体与请求策略。",
			connection: "连接设置", connectionHint: "配置请求使用的 API 端点。",
			baseURL: "接口地址", baseURLHint: "填写包含 /v1 的地址；按模型协议自动使用 /responses 或 /messages。",
			agent: "编程智能体", agentHint: "适配公开 Codex 0.169.0，使用当前会话的真实工具。",
			codexMode: "Codex 模式", codexModeHint: "仅对 AnyRouter 的带工具请求生效。", modeOn: "已开启", modeOff: "已关闭",
			defaultReasoningEffort: "默认推理强度", defaultReasoningEffortHint: "未指定推理强度时使用；不支持的档位回落为自动。",
			agentNote: "会话中已选择的推理强度优先于默认设置。",
			effort_auto: "自动（上游默认）", effort_low: "低（low）", effort_medium: "中（medium）", effort_high: "高（high）",
			effort_xhigh: "更高（xhigh）", effort_max: "最大（max）", effort_ultra: "极高（ultra）",
			credentials: "API 密钥", credentialsHint: "通过凭据服务保存密钥，用于后续请求。",
			apiKey: "API Key", apiKeyPlaceholder: "输入新密钥，已保存的密钥不回显",
			credentialRef: "凭据引用", credentialRefHint: "须与插件配置中的 apiKeyEnv 一致。",
			credentialEmpty: "留空将保留已存密钥。", credentialPending: "新密钥尚未保存", credentialSecurity: "已存密钥不会在界面回显。",
			credentialSaved: "密钥已保存，使用此凭据引用的后续请求将读取新值。",
			credentialFailed: "密钥保存失败，请稍后重试。", saveCredential: "保存密钥",
			advanced: "高级选项", advancedHint: "重试、输出限制与超时，按需调整。",
			advancedNote: "模型列表与可重试错误码可在 YAML 配置中编辑。",
			maxRetries: "重试次数", maxRetriesHint: "请求失败后最多重试的次数。",
			initialDelayMs: "首次退避（毫秒）", backoffHint: "每次重试的等待时间翻倍，直到退避上限。",
			maxDelayMs: "退避上限（毫秒）", maxDelayMsHint: "两次尝试之间的最长等待时间。",
			maxOutputTokens: "最大输出 token", maxOutputTokensHint: "0 表示使用模型默认值。",
			requestTimeoutMs: "请求超时（毫秒）", requestTimeoutMsHint: "单次请求的最长等待时间。",
			overridden: "已覆盖", reset: "恢复默认", readOnly: "本部署的配置为只读。",
			unavailableTitle: "暂时无法配置", unavailable: "该插件当前未加载，加载后即可配置连接和请求策略。",
			loading: "正在加载配置…", save: "保存设置", saving: "保存中…", discard: "放弃更改",
			saveFailed: "设置未保存，已保留更改供你修改后重试。", saved: "设置已保存",
			unsaved: "有未保存的更改", unchanged: "更改后保存以应用设置", configured: "配置已加载",
			invalidNumber: "请输入有效数字；留空使用默认值。", invalidChoice: "请选择有效选项。", invalidForm: "请检查标记为无效的设置。"
		};
		const en = {
			nav: "AnyRouter", title: "AnyRouter", description: "Manage your model relay connection, coding agent and request policy.",
			connection: "Connection", connectionHint: "Set the API endpoint used for requests.",
			baseURL: "API endpoint", baseURLHint: "Include /v1; the model protocol selects /responses or /messages automatically.",
			agent: "Coding agent", agentHint: "Adapted from public Codex 0.169.0, using the current session's actual tools.",
			codexMode: "Codex mode", codexModeHint: "Applies only to AnyRouter requests with tools.", modeOn: "Enabled", modeOff: "Disabled",
			defaultReasoningEffort: "Default reasoning effort", defaultReasoningEffortHint: "Used when no effort is specified. Unsupported levels fall back to automatic.",
			agentNote: "An effort already selected in the session takes priority over this default.",
			effort_auto: "Automatic (upstream default)", effort_low: "Low", effort_medium: "Medium", effort_high: "High",
			effort_xhigh: "Extra high", effort_max: "Max", effort_ultra: "Ultra",
			credentials: "API credentials", credentialsHint: "Store a key in the credentials service for future requests.",
			apiKey: "API Key", apiKeyPlaceholder: "Enter a new key; stored keys are never displayed",
			credentialRef: "Credential reference", credentialRefHint: "Must match apiKeyEnv in the plugin configuration.",
			credentialEmpty: "Leave blank to keep the stored key.", credentialPending: "New key has not been saved", credentialSecurity: "Stored keys are never displayed in the interface.",
			credentialSaved: "Key saved. Future requests using this reference will read the new value.",
			credentialFailed: "Could not save the key. Please try again.", saveCredential: "Save key",
			advanced: "Advanced options", advancedHint: "Adjust retries, output limits and timeouts as needed.",
			advancedNote: "Edit model lists and retryable error codes in the YAML configuration.",
			maxRetries: "Retry attempts", maxRetriesHint: "Maximum retries after a request fails.",
			initialDelayMs: "Initial backoff (ms)", backoffHint: "The wait doubles with each retry up to the backoff limit.",
			maxDelayMs: "Backoff limit (ms)", maxDelayMsHint: "Longest wait between attempts.",
			maxOutputTokens: "Max output tokens", maxOutputTokensHint: "0 uses the model default.",
			requestTimeoutMs: "Request timeout (ms)", requestTimeoutMsHint: "Maximum wait for a single request.",
			overridden: "Overridden", reset: "Reset to default", readOnly: "This deployment's configuration is read-only.",
			unavailableTitle: "Configuration unavailable", unavailable: "This plugin is not loaded. Load it to configure the connection and request policy.",
			loading: "Loading configuration…", save: "Save settings", saving: "Saving…", discard: "Discard changes",
			saveFailed: "Settings were not saved. Your changes are kept so you can correct them and retry.", saved: "Settings saved",
			unsaved: "Unsaved changes", unchanged: "Save your changes to apply them", configured: "Configuration loaded",
			invalidNumber: "Enter a valid number, or leave blank to use the default.", invalidChoice: "Choose a valid option.", invalidForm: "Check the marked settings before saving."
		};

		const ICONS = {
			router: ["M4 8h16M4 16h16M8 4v4m8-4v4M8 16v4m8-4v4", "M4 8v8m16-8v8"],
			link: ["M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2", "M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2"],
			code: ["m8 8-4 4 4 4m8-8 4 4-4 4", "m14 4-4 16"],
			key: ["M15 7a5 5 0 1 1-3.5 8.5L5 22H2v-3l6.5-6.5A5 5 0 0 1 15 7Z", "M16 11h.01"],
			shield: ["M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7l-9-4Z", "m8 12 3 3 5-6"],
			sliders: ["M4 7h7m4 0h5M4 17h3m4 0h9", "M11 4v6M7 14v6"],
			chevron: ["m6 9 6 6 6-6"], check: ["m5 12 4 4L19 6"],
			info: ["M12 8h.01M12 11v5", "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"],
			alert: ["M12 8v5m0 3h.01", "M10.3 3.8 2 18a2 2 0 0 0 1.7 3h16.6a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0Z"],
			loader: ["M21 12a9 9 0 1 1-9-9"], save: ["M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2Z", "M7 3v6h10V3M7 21v-8h10v8"]
		};
		function Icon({ name, className = "" }) {
			return jsxs("svg", { className: "ar-icon " + className, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true,
				children: ICONS[name].map((d, index) => jsx("path", { d }, index)) });
		}
		function Notice({ tone, children, className = "" }) {
			return jsxs("div", { className: "ar-notice " + (tone ? "ar-notice--" + tone : "") + " " + className, role: tone === "error" ? "alert" : "status",
				children: [jsx(Icon, { name: tone === "success" ? "check" : tone === "error" ? "alert" : "info" }), jsx("span", { children })] });
		}
		function CardHeading({ icon, title, hint, children }) {
			return jsxs("div", { className: "ar-card-heading", children: [jsx(Icon, { name: icon }), jsxs("div", { className: "ar-card-heading-copy", children: [jsx("h3", { className: "ar-card-title", children: title }), jsx("p", { className: "ar-caption", children: hint })] }), children] });
		}

		function CredentialEditor({ remote, t, credentialRef, disabled }) {
			const id = react.useId();
			const [key, setKey] = react.useState("");
			const [ref, setRef] = react.useState(credentialRef);
			const [busy, setBusy] = react.useState(false);
			const [notice, setNotice] = react.useState(null);
			const saving = react.useRef(false);
			const refEdited = react.useRef(false);
			react.useEffect(() => { if (!refEdited.current) setRef(credentialRef); }, [credentialRef]);
			async function save(event) {
				event.preventDefault();
				if (disabled || saving.current || !key.trim() || !ref.trim()) return;
				saving.current = true;
				setBusy(true);
				setNotice(null);
				try {
					const result = await remote.credentials.set(ref.trim(), key.trim());
					if (!result.ok) throw new Error(t("credentialFailed"));
					setKey("");
					setNotice({ tone: "success", text: t("credentialSaved") });
				} catch {
					// Never echo a remote error that could contain the submitted secret.
					setNotice({ tone: "error", text: t("credentialFailed") });
				} finally { saving.current = false; setBusy(false); }
			}
			return jsx("section", { className: "ar-card", "aria-label": t("credentials"), children: jsxs("form", { className: "ar-card-body", onSubmit: save, "aria-busy": busy, children: [
				jsx(CardHeading, { icon: "key", title: t("credentials"), hint: t("credentialsHint") }),
				jsxs("div", { className: "ar-grid", children: [
					jsxs("div", { className: "ar-field", children: [
						jsx("label", { className: "ar-label", htmlFor: id + "-key", children: t("apiKey") }),
						jsx("input", { className: "ar-input", id: id + "-key", type: "password", autoComplete: "new-password", spellCheck: false, value: key, placeholder: t("apiKeyPlaceholder"), disabled: disabled || busy,
							"aria-describedby": id + "-key-hint", onChange: (event) => { setKey(event.target.value); setNotice(null); } }),
						jsx("p", { className: "ar-hint", id: id + "-key-hint", children: t(key.trim() ? "credentialPending" : "credentialEmpty") })
					] }),
					jsxs("div", { className: "ar-field", children: [
						jsx("label", { className: "ar-label", htmlFor: id + "-ref", children: t("credentialRef") }),
						jsx("input", { className: "ar-input", id: id + "-ref", autoComplete: "off", spellCheck: false, value: ref, disabled: disabled || busy,
							"aria-describedby": id + "-ref-hint", onChange: (event) => { refEdited.current = true; setRef(event.target.value); setNotice(null); } }),
						jsx("p", { className: "ar-hint", id: id + "-ref-hint", children: t("credentialRefHint") })
					] })
				] }),
				jsxs("div", { className: "ar-credential-footer", children: [
					jsxs("p", { className: "ar-security-note", children: [jsx(Icon, { name: "shield" }), t("credentialSecurity")] }),
					jsxs("button", { className: "ar-button", type: "submit", disabled: disabled || busy || !key.trim() || !ref.trim(), children: [jsx(Icon, { name: busy ? "loader" : "key", className: busy ? "ar-spinner" : "" }), t(busy ? "saving" : "saveCredential")] })
				] }),
				notice ? jsx(Notice, { tone: notice.tone, className: "ar-credential-notice", children: notice.text }) : null
			] }) });
		}

		function ValueField({ t, actions, state, spec, prefix }) {
			const snapshot = state[spec.path] || {};
			const id = prefix + "-" + spec.path;
			const disabled = !state.writable || state.saving;
			const checked = snapshot.text === "true";
			const control = spec.kind === "boolean" ? jsxs("div", { className: "ar-toggle-row", children: [
				jsx("button", { className: "ar-switch", id, type: "button", role: "switch", "aria-checked": checked, "aria-labelledby": id + "-label", "aria-describedby": id + "-hint", disabled,
					onClick: () => actions.edit(spec.path, String(!checked)), children: jsx("span", { className: "ar-switch-thumb" }) }),
				jsx("span", { className: "ar-switch-state", "aria-hidden": true, children: t(checked ? "modeOn" : "modeOff") })
			] }) : spec.kind === "enum" ? jsxs("div", { className: "ar-select-wrap", children: [
				jsx("select", { className: "ar-input ar-select", id, value: snapshot.text ?? spec.defaultValue, disabled,
					"aria-invalid": snapshot.invalid || undefined, "aria-describedby": id + "-hint", onChange: (event) => actions.edit(spec.path, event.target.value),
					children: spec.choices.map((value) => jsx("option", { value, children: t("effort_" + value) }, value)) }),
				jsx(Icon, { name: "chevron", className: "ar-select-chevron" })
			] }) : jsx("input", { className: "ar-input", id, type: "text", inputMode: spec.kind === "number" ? "numeric" : "url", value: snapshot.text ?? "", placeholder: spec.placeholder || "", disabled,
				"aria-invalid": snapshot.invalid || undefined, "aria-describedby": id + "-hint", onChange: (event) => actions.edit(spec.path, event.target.value) });
			return jsxs("div", { className: "ar-field", children: [
				jsxs("div", { className: "ar-field-head", children: [
					jsx("label", { className: "ar-label", id: id + "-label", htmlFor: id, children: t(spec.path) }),
					snapshot.overridden ? jsxs("span", { className: "ar-field-actions", children: [
						jsx("span", { className: "ar-tag", children: t("overridden") }),
						jsx("button", { className: "ar-text-button", type: "button", disabled, onClick: () => actions.resetField(spec.path), "aria-label": t("reset") + ": " + t(spec.path), children: t("reset") })
					] }) : null
				] }),
				control,
				jsx("p", { className: "ar-hint" + (snapshot.invalid ? " ar-error-text" : ""), id: id + "-hint", children: t(snapshot.invalid ? spec.kind === "number" ? "invalidNumber" : "invalidChoice" : spec.hint) })
			] });
		}

		function ModelPicker({ state, actions, remote, t }) {
			const [catalog, setCatalog] = react.useState([]);
			const [busy, setBusy] = react.useState(false);
			const [notice, setNotice] = react.useState(null);
			const running = react.useRef(false);
			const { models, visible } = modelValues(state);
			const selected = new Set(visible.length ? visible : models.map((entry) => entry.id));
			const entries = new Map(models.map((entry) => [entry.id, entry]));
			for (const entry of catalog) if (!entries.has(entry.id)) entries.set(entry.id, entry);
			const disabled = !state.writable || state.saving || busy;
			async function refresh() {
				if (running.current) return;
				running.current = true; setBusy(true); setNotice(null);
				try {
					const result = await remote.llm.discoverModels(SETTINGS_NS, { provider: "anyrelay" });
					if (!result.ok) throw new Error();
					setCatalog(result.value.map((entry) => ({ id: entry.id, name: entry.name || entry.id,
						...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
						...(entry.inputModalities === undefined ? {} : { vision: entry.inputModalities.includes("image") }),
						...(inferModelProtocol(entry.id) ? { protocol: inferModelProtocol(entry.id) } : {}) })));
					setNotice({ tone: "success", text: t("modelsRefreshed") + " (" + result.value.length + ")" });
				} catch { setNotice({ tone: "error", text: t("modelsRefreshFailed") }); }
				finally { running.current = false; setBusy(false); }
			}
			function update(entry, enabled, protocol = entry.protocol) {
				const next = new Set(selected);
				if (enabled) next.add(entry.id); else next.delete(entry.id);
				if (!next.size) { setNotice({ tone: "error", text: t("modelsEmpty") }); return; }
				const merged = new Map(models.map((model) => [model.id, model]));
				if (enabled) merged.set(entry.id, { ...entry, protocol });
				actions.edit("models", JSON.stringify([...merged.values()]));
				actions.edit("visibleModels", JSON.stringify([...next]));
				setNotice(null);
			}
			return jsxs("section", { className: "ar-card ar-card-body", "aria-label": t("modelsTitle"), children: [
				jsx(CardHeading, { icon: "router", title: t("modelsTitle"), hint: t("modelsHint"), children: jsx("button", { type: "button", className: "ar-button", disabled: busy || state.saving, onClick: refresh, children: t(busy ? "modelsRefreshing" : "modelsRefresh") }) }),
				jsx("div", { className: "ar-stack", children: [...entries.values()].map((entry) => jsxs("div", { className: "ar-toggle-row", children: [
					jsxs("label", { className: "ar-toggle-row", children: [jsx("input", { type: "checkbox", checked: selected.has(entry.id), disabled: disabled || !entry.protocol, onChange: (event) => update(entry, event.target.checked) }), jsx("span", { children: entry.name || entry.id })] }),
					jsx("select", { className: "ar-input", style: { width: "auto", marginLeft: "auto" }, "aria-label": t("modelsProtocol") + ": " + entry.id, value: entry.protocol || "", disabled, onChange: (event) => {
						const changed = { ...entry, protocol: event.target.value };
						setCatalog((current) => [...current.filter((model) => model.id !== entry.id), changed]);
						if (selected.has(entry.id)) update(changed, true);
						else if (models.some((model) => model.id === entry.id)) actions.edit("models", JSON.stringify(models.map((model) => model.id === entry.id ? changed : model)));
					}, children: [jsx("option", { value: "", children: t("modelsChooseProtocol") }), ...["responses", "anthropic", "gemini"].map((value) => jsx("option", { value, children: value }, value))] })
				] }, entry.id)) }),
				notice ? jsx(Notice, { tone: notice.tone, children: notice.text }) : null
			] });
		}

		function AnyRouterSection(props) {
			const t = props.t;
			const state = props.useAnyRouterForm((snapshot) => snapshot);
			const prefix = react.useId();
			const [saved, setSaved] = react.useState(false);
			const previousSaving = react.useRef(false);
			const discard = react.useRef(props.discard);
			discard.current = props.discard;
			react.useEffect(() => () => discard.current(), []);
			react.useEffect(() => {
				if (previousSaving.current && !state?.saving) setSaved(!state?.failed && !state?.dirty);
				if (state?.dirty || !state?.available) setSaved(false);
				previousSaving.current = Boolean(state?.saving);
			}, [state?.saving, state?.failed, state?.dirty, state?.available]);
			const loading = !state || state.status === "loading";
			const unavailable = !loading && (state.status === "unavailable" || state.available === false);
			const status = loading ? "loading" : unavailable ? "unavailableTitle" : !state.writable ? "readOnly" : state.dirty ? "unsaved" : saved ? "saved" : "configured";
			const invalidAdvanced = FIELD_GROUPS.advanced.some((spec) => state?.[spec.path]?.invalid);
			const field = (spec) => jsx(ValueField, { t, actions: props, state, spec, prefix }, spec.path);
			return jsxs("div", { className: "anyrouter-settings", children: [
				jsx("style", { children: STYLES }),
				jsxs("header", { className: "ar-header", children: [
					jsxs("div", { children: [jsxs("div", { className: "ar-heading", children: [jsx("span", { className: "ar-logo", children: jsx(Icon, { name: "router" }) }), jsx("h2", { className: "ar-title", children: t("title") })] }), jsx("p", { className: "ar-description", children: t("description") })] }),
					jsx("span", { className: "ar-status " + (state?.dirty ? "ar-status--warning" : !loading && !unavailable && state.writable ? "ar-status--success" : ""), role: "status", children: t(status) })
				] }),
				loading ? jsxs("div", { className: "ar-card ar-card-body", "aria-busy": true, role: "status", "aria-label": t("loading"), children: [
					jsx("div", { className: "ar-skeleton ar-skeleton-label" }), jsx("div", { className: "ar-skeleton" }), jsx("p", { className: "ar-caption", children: t("loading") })
				] }) : unavailable ? jsxs("div", { className: "ar-card ar-empty", role: "status", children: [
					jsx(Icon, { name: "info" }), jsx("h3", { className: "ar-card-title", children: t("unavailableTitle") }), jsx("p", { className: "ar-caption", children: t("unavailable") })
				] }) : jsxs("div", { className: "ar-stack", "aria-busy": state.saving, children: [
					!state.writable ? jsx(Notice, { children: t("readOnly") }) : null,
					jsxs("section", { className: "ar-card ar-card-body", "aria-label": t("connection"), children: [
						jsx(CardHeading, { icon: "link", title: t("connection"), hint: t("connectionHint"), children: jsxs("div", { className: "ar-protocols", children: [jsx("span", { className: "ar-tag", children: "Responses" }), jsx("span", { className: "ar-tag", children: "Anthropic" }), jsx("span", { className: "ar-tag", children: "Gemini" })] }) }),
						FIELD_GROUPS.connection.map(field)
					] }),
					jsxs("section", { className: "ar-card ar-card-body", "aria-label": t("agent"), children: [
						jsx(CardHeading, { icon: "code", title: t("agent"), hint: t("agentHint") }),
						jsx("div", { className: "ar-grid", children: FIELD_GROUPS.agent.map(field) }),
						jsx("p", { className: "ar-hint ar-agent-note", children: t("agentNote") })
					] }),
					jsx(ModelPicker, { t, state, actions: props, remote: props.remote }),
					jsx(CredentialEditor, { t, remote: props.remote, credentialRef: state.credentialRef || "ANY_API_KEY" }),
					jsxs("details", { className: "ar-card ar-disclosure", children: [
						jsxs("summary", { children: [jsx(Icon, { name: "sliders" }), jsxs("div", { children: [jsx("h3", { className: "ar-card-title", children: t("advanced") }), jsx("p", { className: "ar-caption", children: t("advancedHint") })] }),
							invalidAdvanced ? jsx("span", { className: "ar-status ar-status--warning", children: "!" }) : null,
							jsx(Icon, { name: "chevron", className: "ar-chevron" })] }),
						jsxs("div", { className: "ar-card-body", children: [jsx("div", { className: "ar-grid", children: FIELD_GROUPS.advanced.map(field) }), jsx("p", { className: "ar-hint ar-disclosure-note", children: t("advancedNote") })] })
					] }),
					state.failed ? jsx(Notice, { tone: "error", children: t("saveFailed") }) : state.invalid ? jsx(Notice, { tone: "error", children: t("invalidForm") }) : null,
					jsxs("footer", { className: "ar-footer", children: [
						jsxs("p", { className: "ar-footer-message", role: "status", children: [jsx(Icon, { name: state.saving ? "loader" : saved ? "check" : "info", className: state.saving ? "ar-spinner" : "" }), t(state.saving ? "saving" : state.dirty ? "unsaved" : saved ? "saved" : "unchanged")] }),
						jsxs("div", { className: "ar-footer-actions", children: [
							jsx("button", { className: "ar-button", type: "button", disabled: !state.writable || !state.dirty || state.saving, onClick: props.discard, children: t("discard") }),
							jsxs("button", { className: "ar-button ar-button--primary", type: "button", disabled: !state.writable || !state.dirty || state.invalid || state.saving, onClick: props.save, children: [jsx(Icon, { name: state.saving ? "loader" : "save", className: state.saving ? "ar-spinner" : "" }), t(state.saving ? "saving" : "save")] })
						] })
					] })
				] })
			] });
		}

		// Keep the host's staged, revision-fenced settings mutations unchanged.
		class AnyRouterFormController {
			constructor(scope) {
				this.scope = scope;
				this.form = new primitives.SettingsFormModel(scope, FIELDS.map(fieldSpec));
				this.store = this.form.bind(() => this.projection());
			}
			projection() {
				const snapshot = this.scope.getSnapshot();
				const out = Object.assign({ status: snapshot.status, credentialRef: snapshot.value?.apiKeyEnv || "ANY_API_KEY" }, this.form.shell());
				for (const spec of FIELDS) out[spec.path] = this.form.field(spec.path);
				return out;
			}
			inject() { return Object.assign({ hooks: { anyRouterForm: this.store } }, this.form.actions()); }
			dispose() { this.form.dispose(); }
		}

		Object.assign(zh, { modelsTitle: "上游模型", modelsHint: "刷新使用已保存的接口地址与密钥；勾选后保存设置。未披露的容量继承全局配置，未知协议须手动选择。", modelsRefresh: "刷新全部模型", modelsRefreshing: "刷新中…", modelsRefreshed: "已刷新上游模型，原有选择保持不变", modelsRefreshFailed: "刷新失败，请检查已保存的密钥、接口地址与上游服务。", modelsEmpty: "至少保留一个启用模型。", modelsProtocol: "模型协议", modelsChooseProtocol: "请选择协议" });
		Object.assign(en, { modelsTitle: "Upstream models", modelsHint: "Refresh uses the saved endpoint and credential. Select models, then save settings. Undisclosed capacities inherit global settings; choose unknown protocols manually.", modelsRefresh: "Refresh all models", modelsRefreshing: "Refreshing…", modelsRefreshed: "Upstream catalog refreshed; existing selections preserved", modelsRefreshFailed: "Refresh failed. Check the saved credential, endpoint and upstream service.", modelsEmpty: "Keep at least one model enabled.", modelsProtocol: "Model protocol", modelsChooseProtocol: "Choose protocol" });
		const inject = ["slots", "locale", "remote", "remote.credentials", "remote.llm", "configForms"];
		function apply(ctx) {
			const t = ctx.locale.bind(NS);
			const remote = { credentials: ctx.remote.credentials, llm: ctx.remote.llm };
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-anyrouter-provider: dictionaries");
			const controller = new AnyRouterFormController(ctx.configForms.get(SETTINGS_NS));
			ctx.effect(() => () => controller.dispose(), "dsh-anyrouter-provider: form subscription");
			ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NS], () => ctx.slots.inject("settings.models.provider-card", () => ctx.slots.register(
				{ name: "settings.models.provider-card", key: SETTINGS_NS, inject: () => Object.assign({ t, remote }, controller.inject()) }, AnyRouterSection
			))), "dsh-anyrouter-provider: provider card");
			ctx.effect(() => ctx.configForms.whileServed([SETTINGS_NS], () => ctx.slots.inject("settings.section", () => ctx.slots.register(
				{ name: "settings.section", id: "anyrouter", order: 41, label: () => t("nav"), locale: NS, inject: () => Object.assign({ t, remote }, controller.inject()) }, AnyRouterSection
			))), "dsh-anyrouter-provider: settings section");
		}
		return { NS, SETTINGS_NS, apply, inject, ModelPicker, inferModelProtocol, fieldSpec };
	}
});
