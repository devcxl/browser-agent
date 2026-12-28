# Browser Agent

This context covers natural-language interactions that help a user inspect and organize browser resources while retaining control over changes to those resources.

## Language

**工具类别**:
A named group of browser capabilities that may be made available to the agent for a user request.
_Avoid_: 工具组, when referring to the codebase's `ToolCategory` concept.

**元素快照**:
The `page_snapshot` result: a bounded list of interactive elements from the top-level document and open shadow roots, excluding iframes. The first call in a document (or `full: true`) returns the full inventory; later calls return an incremental diff of added/semantically changed items and `removed` refs, ignoring bbox-only jitter.
_Avoid_: DOM dump, when it implies the full page structure.

**快照 ref**:
The stable within-document identifier (`s<documentId>:<elementOrdinal>`) used by page interaction actions; unrelated DOM changes and later snapshots do not invalidate unchanged refs. A ref fails closed with `navigated`, `stale-ref`, `detached`, `identity-changed` or `not-found` when the document, element connection or tag/role/name identity no longer matches; it is never auto-resolved by name.
_Avoid_: selector, old/shorter-lived snapshot-local numbering, or treating a new snapshot as global invalidation.

**可操作性等待**:
The bounded pre-dispatch wait for write page actions after security/preflight checks: default 2000ms (`waitTimeoutMs`, max 5000ms) for the same target ref to remain connected/identified, be visible, stable for two frames, enabled, not inert, unoccluded, hit-testable and action-appropriate (editable/non-readonly for typing, focusable for keys). Timeout returns the last blocking reason with `timeout: true` and `elapsedMs`, never dispatches, and never switches targets.
_Avoid_: unbounded retry, silently clicking a same-name replacement, or treating timeout as success.

**动作附带快照**:
The optional `includeSnapshot: true` (default false) on `page_click`/`page_type`/`page_select`/`page_press_key`: a successful action appends the post-action incremental snapshot under `data.snapshot`. It remains sensitive page content with the same untrusted wrapping and data-egress rules, and non-YOLO runs require the site's explicit `read` policy allow (act=allow cannot smuggle a snapshot read). Failures never include it and risk/confirmation/preflight do not change.
_Avoid_: enabling it by default, using act permission as read permission, or treating the appended snapshot as low-sensitivity tool metadata.

**页面交互动作分级**:
The static risk and side-effect defaults of page interaction tools: `page_hover`/`page_wait`/`page_scroll` are low/none; `page_type`/`page_select`/`page_press_key` are medium/write except Enter or submit-like keys escalate per call to high and per-call confirmation; `page_click` stays high/write; `page_navigate`/`page_history` are medium/navigation; read tools are low/none while keeping sensitive result filtering. A plan approval only covers non-escalated medium actions and never covers high/critical actions.
_Avoid_: treating all page tools as high-risk, or treating medium write/navigation tools as confirmation-free outside an approved plan.

**敏感字段判定**:
The metadata-only classification of a form control as a password, OTP, payment-card or identity field using input type, autocomplete tokens, name/id, ARIA labels and associated label text, without reading its current value. Every model-driven write/select/key action targeting such a field is hard-rejected with `sensitive-field` and routed to handover or manual entry, even under YOLO mode.
_Avoid_: reading or comparing current field values, or allowing per-call confirmation to override the rejection.

**高级交互降级边界**:
The fail-closed rule set for interactions the extension cannot safely automate: native alert/confirm/prompt/beforeunload dialogs are never auto-accepted or cancelled; file uploads, drag/right-click, complex rich-text editors, Canvas and explicit iframe/closed-shadow-root targets return structured unsupported/sensitive failures (`unsupported-control`, `unsupported-interaction`, `native-dialog-required`, `file-upload-requires-handover`, `iframe-unsupported`, `closed-shadow-root-unsupported`) and require a handover request or manual completion. No MAIN-world override, debugger `sendCommand`, iframe/frame routing, or extra manifest permissions are added.
_Avoid_: claiming support by constructing scripts or synthetic file paths, or silently failing as a generic not-found error.

**工具路由**:
The decision about which tool categories are relevant to a user's current request.
_Avoid_: tool selection, when it could mean a user manually choosing tools.

**技能目录**:
The per-run list of enabled, effective skills' name and description shown to the model so it can decide which skill to activate; disabled, unconfirmed or overridden skills are absent.
_Avoid_: full skill list, when disabled skills are included.

**技能激活**:
Loading a skill's instructions and resource manifest into the current run by name, with text resource contents read on demand by path.
_Avoid_: loading all skill resources upfront.

**Jev 决策**:
A bounded, structured choice made by Jev from options supplied by the application; it is not a conversational response or an instruction to perform a browser action.
_Avoid_: Jev chat, Jev agent.

**候选类别**:
The finite set of destinations available to a classification task, defined independently for each kind of browser resource.
_Avoid_: model-generated category names.

**书签分类**:
The assignment of bookmarks to candidate bookmark categories.

**标签页分类**:
The assignment of open tabs to candidate tab categories via the Jev decision service, reviewed in a read-only organize preview before the runtime applies the resulting tab groups.
_Avoid_: automatic tab organization, when the user has not confirmed the preview.

**标签页分组**:
The assignment of open tabs to candidate tab groups.

**整理预览**:
A review of proposed bookmark or tab assignments before those changes are applied.
_Avoid_: automatic organization, when the user has not confirmed the proposed changes.

**操作审批**:
The decision that a specific tool invocation may execute, based on risk, target, permissions and Expert Mode. It is never implied by provider connection type or data authorization.
_Avoid_: treating `isLocalTrusted` as an approval switch.

**计划批准**:
A run-scoped, user-approved execution plan that covers only medium-risk actions within its listed tools and sites; it never expands tool availability, read-only mode, Expert bounds, or data egress. High and critical actions still need per-call confirmation.
_Avoid_: treating plan approval as blanket permission for high/critical actions.

**接管请求**:
A model-initiated pause asking the user to complete a step the agent must not perform itself (sign-in, 2FA, CAPTCHA, payment confirmation, consent) in a target tab. Completing it resumes the run; cancelling or the 10-minute timeout returns a structured failure and closes mutating tools for the rest of the run.
_Avoid_: treating a handover as operation approval, or collecting credentials in chat.

**Agent 工作区**:
The run-scoped, optional tab group titled `Agent · <conversation title> · #<conversation hash>` that contains only tabs the agent opened during that run. The latest run's record is persisted per conversation; it is retained after the run and can be collapsed or its verified tabs closed, without moving or closing the user's own tabs. A restored record is invalid once its group no longer resolves by title in the recorded window, or when a recorded tab is no longer in that group; cleanup only deletes targets that pass that identity check. When tab groups are unavailable it degrades to no grouping.
_Avoid_: treating it as a general tab organizer, as permission to move existing tabs, or as a durable record of every run.

**运行摘要**:
The low-sensitivity end-of-run record attached to the final assistant message's optional `runSummary` metadata: steps, duration, tokens, failures, changes, handovers and a tool timeline. It is derived from existing `ToolCallRecord`s and never stores page body text, raw tool arguments, or screenshots; reloading the conversation restores it.
_Avoid_: audit log, full trace.

**运行宿主**:
The background owner of a conversation's agent run: it holds the single active run identity, execution loop, pending decisions and controller lease, persists only a minimal low-sensitivity run record, and exposes snapshots/events to attachable UI views. A UI view is a temporary subscriber; unmounting or reloading it never stops the run.
_Avoid_: treating the sidepanel or floating iframe as the run owner, or assuming the background service worker never restarts.

**运行控制器**:
The single connected UI view allowed to send, stop, approve, resolve data grants or settle handovers for the active run. When it disconnects, a remaining view attached to the same conversation may take over; another attached view may also take over only through an explicit user-triggered request, with stale or duplicate commands from former controllers rejected. Handoff preserves still-valid pending requests without resetting their timeouts or authorizing them.
_Avoid_: letting every connected view act independently, treating view attachment or focus as an approval, or auto-taking control when switching views.

**页面任务暂停**:
The state after an expected navigation or executor loss when any of task identity, single executor, original tab, expected navigation, progress or current permission cannot be verified, or the next step is not side-effect `none`. It carries a reason and last known progress, keeps the conversation and known streamed fragment, and waits for an explicit manual continue which re-verifies; it never replays navigation, writes, destructive actions, result-unknown submissions or stale snapshot refs. Persisted checkpoints contain only low-sensitivity metadata: display URLs are sanitized to origin+path, and full navigation targets are stored only as irreversible digests (no title, query, token or credentials). After a cross-site continuation is verified, every remaining step stays read-only through tool filtering and the Guardrail `runReadOnly` hard gate; resumed runs must call the normal `page_snapshot` tool rather than receiving pre-fetched page content, and unrecoverable pause reasons (`result-unknown`, `handover-pending`, etc.) are persisted and refuse continuation.
_Avoid_: treating login return as completed handover, reusing old approvals/snapshot refs, retrying non-read-only steps automatically, prefetching page bodies outside approval/filtering, or persisting raw URLs/titles.

**分屏交接**:
The explicit handoff of a conversation between the floating chat on an original page tab and a native split-view main interface. The background creates or reuses the proven split pair; a one-time claim lets the main view adopt the original page tab as the original conversation's explicit page target, wait for the run snapshot and confirm, and the background atomically transfers run control to the matching chat-tab connection (incrementing `controlEpoch`) only after re-verifying live pairing, page operability and the unchanged original conversation; failure rolls back and keeps the original floating view as controller. The handoff credential is consumed once: a refresh or claim after success restores only the current display conversation, pairing and return capability, never replaying target adoption, control transfer, confirmation or pending input. The original handoff conversation/target are immutable while `syncSelection` updates only the current displayed conversation. On success the original page keeps only the floating ball, and clicking it—even from another tab carrying the same conversation—locates the existing main chat tab without creating another pair, panel or run. Returning checks live pairing, page operability, widget settings and content-script acknowledgement before releasing a proven pair and reopening the floating chat with the currently selected conversation; any failure preserves the main view/pair. Automatic closing of an extension chat tab is allowed only after re-reading the live tab identity (extension split URL, same window, original pairing, not repurposed). Pending requests remain single-request, same-timeout state across views and dialogs expose an explicit handoff action that never settles or dismisses them.
_Avoid_: treating expand/return/focus as operation approval, copying the conversation into a second parallel task, opening a second floating panel while the main view exists, treating a consumed credential as replayable, or closing a tab that is no longer provably the extension's split chat page.

**返回悬浮聊天**:
The explicit main-interface action that verifies the original page can display the floating widget (operable page, enabled/non-blacklisted settings, content-script ping and acknowledged sync) before releasing a proven split pair and reopening the floating chat on the original page tab for the conversation currently selected in the main view, then safely closing only the verified extension chat tab. Directly closing the chat tab or unsplitting in the browser only leaves the ball; clicking it later reopens the same conversation with its draft and read position restored, without cancelling or approving anything. Uncommitted home drafts and accepted queued messages travel as one-time, conversation-isolated handoff input and are never duplicated on restore.
_Avoid_: closing the user's page, auto-approving pending requests, restoring the earlier conversation/target after the user switched chats, or hiding failures behind a half-released handoff.

**前台新标签跟随**:
Moving the same conversation's floating display (conversation ID, draft via conversation scope, open/closed state) to a tab this task explicitly opened in the foreground and which is still frontmost, showable and verified when loading completes. It requires an explicit `status === 'complete'` update, tracks tab activation and window focus to cancel pending migrations when the user leaves early, handles tabs already complete at registration, verifies the current controller connection/control epoch and that the target content script can receive the display, and reloads the original tab's iframe on next open after migration or exclusive collapse so stale drafts cannot overwrite newer edits. The original tab keeps only the floating ball and can reattach by explicit click; background-opened or manually opened tabs, activating existing tabs, switching away early, or main-interface control never trigger migration. It changes display only, never page targets or authorization.
_Avoid_: copying conversations, following by domain/focus, or opening a second panel for the same conversation.

**运行草稿**:
The low-sensitivity progress checkpoint of an in-flight assistant bubble stored on its own message row with optional `runId` / `runStatus`. It lets a reconnecting view show the same streaming message and lets a lost executor leave known fragments marked `interrupted` or `resultUnknown`; it is not a run summary and never carries credentials or tool arguments. Old messages without these fields remain normal completed messages.
_Avoid_: persisting page bodies or tool inputs as a recovery summary, or replaying a step to reconstruct progress.

**运行时间线**:
The per-tool rows inside a run summary: tool name, risk level, low-sensitivity target (title/url/tab id), success/failure, duration and sensitivity. It is a user-facing review aid, not a compliance record; `minimal` chat detail level hides it and keeps only the summary statistics.
_Avoid_: treating the timeline as complete or tamper-proof evidence.

**数据外发授权**:
An explicit, per-conversation and per-provider permission for sensitive tool results to leave the browser toward a remote provider. Critical data is never sent to a remote provider.
_Avoid_: provider-wide trust, global sensitive-data switch.

**连接类型**:
Whether a provider endpoint is local (loopback/private) or remote, used only by data rules.
_Avoid_: local trusted, when it implies action approval or data authorization.

**运行时策略**:
The shared decision layer that evaluates action approval and data egress; the sidepanel and background enforce it at different boundaries.

**工具副作用级别**:
The declared effect of a tool on browser or user data: none, navigation, write, or destructive. Read-only mode exposes only tools with side effect none.
_Avoid_: risk level, when referring to side effects; risk level drives confirmation, not whether a tool changes anything.

**只读模式**:
A run-scoped tool gate that exposes only tools with side effect none; it is independent of operation approval, data egress authorization, and site policy.
_Avoid_: safe mode, when implying a complete security guarantee.

**站点策略**:
The per-registrable-domain read/act decision (`allow`, `ask`, `block`) that gates site-scoped tools independently of operation approval, data egress authorization, and read-only mode. An allow only removes the site-layer prompt; it never lowers risk-based confirmation.
_Avoid_: treating a site allow as blanket permission for critical actions.

**YOLO 模式**:
An explicit high-risk opt-in setting (default off, manually saved as `agentSettings.yoloMode`) that makes a run auto-approve operation approvals, site policies, plan/Expert/permission gates, and sensitive-data egress without confirmation. Read-only mode, cross-site read-only continuation, plan read-only, cancelled-handover mutation bans, page-target verification, unknown-tool rejection, user handovers, and actual browser permissions still take precedence.
_Avoid_: enabling it by default, letting it override read-only/target verification, or treating it as bypassing login/2FA handovers.

**站点权限撤销**:
Removing a site policy entry in Settings → Data; the next tool approval re-reads the policy and therefore asks first. Revocation never edits existing conversation history.
_Avoid_: silent policy rewrite during an active run.

**敏感 host 清单**:
A built-in, versioned list of host suffixes (banking, payment, password managers, email, health, enterprise admin) whose site policy can only be tightened: both the read and act axes are forced to ask and always-allow is unavailable. Site keys remain eTLD+1, so a sensitive host never marks the whole registrable domain as sensitive.
_Avoid_: treating the list as a permission grant, a general blocklist of platform registrable domains, or a substitute for risk-based confirmation.

**按需工具发现**:
An explicit, model-initiated request during a run for additional tool categories; the selector grants only categories within the current permission and Expert bounds.
_Avoid_: automatic tool expansion.

**网页操作目标**:
The tab and window page tools operate on: by default the current active page in the trusted window, snapshotted and re-verified at run start, before page-tool approval, and before execution; a user may instead pin a specific tab for the conversation (unpin returns to following the current page). Page tools may only act on this target, tabs the user explicitly selected for the turn, or tabs this run provably opened. The trusted window is fixed per extension connection, preferring the sender tab and otherwise the panel's own `windows.getCurrent`; target RPCs never accept another connection's window. A pinned target that closes, moves window, becomes restricted, or navigates to another site pauses page operations and invalidates the old approval/site-policy applicability; it never falls back to the current page. The target carries no site policy, action approval, read-only mode, or data-egress authorization.
_Avoid_: treating focus changes during a run as rewriting the binding, silently substituting another page for an invalid pinned target, or using an extension page or restricted tab as a page target.

**运行上下文绑定**:
The run-start low-sensitivity snapshot of the browser state used for context and site resolution. Page operations require the **网页操作目标** resolved for this run (pinned target or the run-start snapshot of the current active page) or another provable target source, and focus changes never rewrite that binding.
_Avoid_: live active-tab following during a run, or using `activeTab` outside the run-start target resolution.

**会话草稿**:
The unsent composer text stored on its own conversation record and restored only for that conversation; it never becomes a message, model input, run summary, or site-visible data. Sending clears only the sending conversation's draft.
_Avoid_: treating a draft as queued context or as per-site state.

**阅读位置**:
The saved scroll position (`scrollTop` plus an `atBottom` flag) of a conversation's message list, used to restore where the user was reading when they return; a conversation without one opens at the latest message.
_Avoid_: per-tab scroll memory, or per-site reading history.

**语音输入**:
The composer dictation action that turns speech into draft text using the configured ASR settings and appends it without sending. It shares one microphone entry with **语音对话**; the two never capture audio at the same time.
_Avoid_: auto-sending dictated text, or calling it voice mode.

**语音对话**:
The real-time voice conversation opened from the composer's microphone menu: browser speech recognition sends final transcripts to the Agent and reads replies aloud with browser TTS. It opens without starting the microphone, is distinct from ASR-provider dictation, and stops when **语音输入** starts.
_Avoid_: 语音模式 when distinguishing it from dictation, or treating it as ASR Provider dictation.

**ASR 形态**:
The capability shape of a speech recognizer: browser-native, file-transcription, or streaming. Forms differ in interim results, authentication and cancellation, so they are not interchangeable.
_Avoid_: a single compatibility switch.

**默认识别引擎**:
The recognizer used when the user presses the microphone without choosing a provider: browser recognition when available, with local processing preferred.
_Avoid_: silently sending audio to a different provider.

**官方 ASR 直连**:
File transcription that calls a provider's official HTTP API directly from the extension, using the user's own key; Doubao uses Ark `/audio/transcriptions`, Qwen uses Bailian `/chat/completions`.
_Avoid_: bridge, when referring to Doubao or Qwen speech recognition.

**WebMCP 页面工具**:
A tool that the current page registers through `document.modelContext`; its descriptions, parameters and results are untrusted external data and never constitute user approval. Only read-only tools are consumed in the first version, and only for explicitly allowed origins.
_Avoid_: treating page tools as browser tools or page-provided prompts as instructions.

**WebMCP 站点授权**:
The per-origin allowlist that permits the extension to list and execute that site's read-only page tools; it is independent of Expert Mode and can be revoked at any time.
_Avoid_: host permission, when referring to the explicit WebMCP allowlist.

**不可信内容包裹**:
The textual boundary added only to the model-facing copy of page/WebMCP results: source metadata plus a per-result marker. Persisted tool results stay raw; local heuristics may mark content suspicious but never block, authorize, or replace application enforcement.
_Avoid_: treating the wrapper as a guarantee against prompt injection, or persisting the wrapped text.

**供应商预设**:
A bundled snapshot of a well-known model provider's endpoint, featured models, and model capabilities, used to configure chat without editing endpoints or model parameters.
_Avoid_: template, when referring to the runtime fast path.

**快速配置**:
The minimal provider setup path: choose a provider preset, enter an API key, and choose a model. Endpoint and model capabilities are derived automatically.
_Avoid_: wizard, when referring to the full advanced editor.

**高级配置**:
The full provider editor that exposes endpoint, headers, model parameters, the models.dev catalog, and custom OpenAI-compatible endpoints.
_Avoid_: treating advanced fields as required for first-time setup.

**ASR Provider**:
A speech recognizer configuration owned by the ASR settings, with its own credentials, consent and lifecycle; it is never part of a chat provider's configuration.
_Avoid_: voice model on a chat provider, when referring to ASR credentials.

**受限脚本执行**:
Running a skill's single-file JavaScript (`scripts/*.js` or `.mjs`) in a pure-computation QuickJS sandbox with no network, filesystem, skill resources or extension APIs, authorized only for built-in skills or skills the user confirmed.
_Avoid_: treating Python or shell scripts as executable, or running scripts from unconfirmed skills.

**代码编排**:
The model-orchestrated execution of a single-file JavaScript snippet in the restricted QuickJS sandbox via the `code_run` tool: the snippet calls the current run's read-only tools through a host bridge (`tools.<name>(args)`), and every bridged call still passes through guardrail, site policy, read-only and page-target checks. Phase one rejects write/navigation tools and any call that would need nested confirmation, plan approval or site ask; final output is untrusted wrapped sensitive data.
_Avoid_: treating code mode as a permission bypass, a general network/DOM sandbox, or a write-tool orchestration channel.
