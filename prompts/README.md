# Codex behavior profile for AnyRouter

[codex-dsh.md](codex-dsh.md) is an English behavioral profile adapted for dsh from the public Codex 0.169.0 GPT-6.1-sol and GPT-6-astra instruction templates. It is a maintained adaptation, not a verbatim Codex system message or an export of any conversation's hidden instructions.

## Public source and license

- Upstream project: [OpenAI Codex](https://github.com/openai/codex).
- Release tag: [rust-v0.169.0](https://github.com/openai/codex/tree/rust-v0.169.0).
- Pinned commit: [d32063f96c2dff1dc96af839b3952abb6acfeda4](https://github.com/openai/codex/tree/d32063f96c2dff1dc96af839b3952abb6acfeda4).
- Source catalog: [codex-rs/models-manager/models.json](https://github.com/openai/codex/blob/d32063f96c2dff1dc96af839b3952abb6acfeda4/codex-rs/models-manager/models.json), using each named model's model_messages.instructions_template field.
- License for the upstream material and this derived prompt: [Apache-2.0](LICENSE). This verified license copy and the upstream [NOTICE](NOTICE) are included in the plugin package.

The original GPT-6.1-sol and GPT-6-astra templates can be inspected in the pinned public catalog above. The installed plugin requires only the adapted profile, model metadata and attribution files packaged in this directory. This adaptation uses public static resources; it contains no credentials, session history, or server-side instructions.

## Adaptation changes

The profile retains the shared behavioral core: act on implementation requests, persist through authorized work, preserve conversation constraints, read before editing, verify the result, communicate concisely, and follow applicable user and project instructions. Shared guidance is condensed and wording is adapted to the dsh host.

The adaptation removes the fixed Codex and GPT model identity, hard-coded response-channel names, Codex-specific function and asynchronous-question interfaces, automatic assumptions about context compaction, and Codex-specific skill, orchestrator, connector, and plugin discovery conventions. File references and question handling follow dsh's current interface rather than Codex UI conventions.

Tool-use instructions are rewritten around the schemas supplied for the actual request. The profile does not claim that file, shell, patch, planning, question, or subagent tools are always present. It neither registers tools nor substitutes an execution framework, and it does not change permissions or presets. The native or programmatic executor selected by dsh supplies the applicable calling protocol and dynamic tool guidance.

## Integration contract

The AnyRouter provider uses this profile when codexMode is enabled and the current request includes at least one tool schema. It prepends the profile before the existing dsh runtime context and dynamic tool guidance, preserving the actual tool definitions and execution loop. Requests without tools keep their existing prompt behavior. Other providers and global dsh presets are outside this profile's scope.

The caller must package codex-dsh.md as a UTF-8 resource alongside this attribution and an Apache-2.0 license copy. The source artifacts are provenance references; they are not loaded into model requests.

Reusing this behavioral profile does not reproduce Codex's complete runtime, model configuration, context management, UI, or optional capabilities. Verification of tool calling still requires testing the AnyRouter request conversion, streamed function-call arguments, tool results, and the executor currently selected in dsh.

## Reasoning metadata

[model-reasoning.json](model-reasoning.json) contains exact model IDs and their supported reasoning identifiers from the same public catalog. It records the catalog defaults for provenance; the plugin's auto setting leaves reasoning.effort unspecified so the relay chooses its own default. A supported configured default applies only when the conversation has no explicit selection. Unsupported configured defaults fall back to auto; unsupported explicit conversation selections remain subject to dsh SDK validation.

Only Responses models with an exact catalog match expose this metadata. This is client capability information, not a probe or guarantee of the relay's available channels or reasoning levels. Anthropic's existing thinking behavior is unchanged.
