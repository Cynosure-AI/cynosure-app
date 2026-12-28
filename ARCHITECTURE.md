# Agent and chat execution flows

**Verified against the code on Sept 26, 2026.**

## Agent-backed chats and configuration snapshots

An agent is a reusable starting preset. Creating a conversation records its `agent_id` and initializes `execution_config_json` from the agent definition (model/provider, tools, subagents, prompt, reasoning and routing flags, and assigned memory folders). Free Chat uses the same conversation machinery with no agent ID and a default free-chat configuration.

The web UI loads the conversation's agent, then restores its conversation-specific execution config. On each send it passes the current UI choices in the run request. The server resolves the conversation's agent and builds an `ExecutionPreset` snapshot for that execution: configured tool keys and subagent assignments are copied, while per-chat choices such as model/provider, system prompt, auto-tool routing, and auto-memory are applied as overrides. The run therefore uses the submitted configuration even if the reusable agent definition is edited later; edits to the agent definition do not rewrite an existing conversation's saved config.

After planning/resolving the model, the server persists the effective conversation config, including resolved provider/model, so reopening the conversation restores its settings. Tools actually used by routing may also be persisted as sticky allowed tools for follow-up turns. The user can keep overrides scoped to the chat, reset them to the agent baseline, or explicitly apply them to the reusable agent. Free Chat has its own captured preset for UI choices.

```mermaid
flowchart TD
  A[Agent definition or Free Chat defaults] --> B[Create conversation with agent_id and initial config]
  B --> C[Restore conversation config in UI]
  C --> D[Send current UI choices with each turn]
  D --> E[Resolve agent and snapshot execution preset]
  E --> F[Plan and run turn]
  F --> G[Persist resolved conversation config]
```

## Auto memory router

Memory routing runs during pre-execution when auto memory is enabled and there is a text query. An explicit empty memory-folder selection suppresses retrieval; otherwise the selected/assigned folder scope and the agent identity constrain memory search. Free Chat has no agent-specific memory identity.

Dedicated media models (image, video, transcription; see `resolveMediaOutput`) skip task-context planning and both automatic routers, because their request carries only the user's prompt and attachments.

The router combines the current request with a short recent-conversation context and any planned query expansions. It retrieves memory chunks by hybrid search (dense embeddings plus BM25, fused by reciprocal rank), fuses the results of all queries, filters weak or duplicate matches, then selects context. Queries to instruction-tuned embedding models (Qwen3-Embedding, GTE-Qwen, BGE v1.5) carry the model's retrieval instruction; documents are embedded without one. LLM curation sees up to 20 candidates, each with its document title, section and last change, so a chunk from the middle of a note is still attributed to the note's subject. These defaults live in `retrieval-options.ts`. Depending on configuration, selection uses the memory reranker or a small LLM curation call. The curation step can reject weakly related evidence and request one bounded corrective retrieval. If curation is unavailable, ranked results are used as fallback. With the reranker enabled, its score is the only relevance gate, so a failed or score-less rerank injects no memory rather than unranked matches; the timeline shows the failure and its cause. The two modes stay independent: a rerank failure never falls through to LLM curation. Selected evidence is inserted into the main model context as marked, untrusted retrieved context, with provenance attached for the UI. If the router fails, the turn continues without injected memory.

```mermaid
flowchart TD
  A[Current user request] --> B[Check auto-memory flag, query, and folder scope]
  B --> C[Build retrieval queries from request, recent turns, and expansions]
  C --> D[Hybrid search of scoped memory chunks; rerank results when enabled]
  D --> E[Fuse candidates and filter weak or duplicate matches]
  E --> F{Memory reranker enabled?}
  F -->|Yes| G[Use top-ranked memory candidates]
  F -->|No| H[LLM curates chunks]
  H --> I{Evidence sufficient or correction available?}
  I -->|No, one bounded retry| J[Run corrective retrieval]
  J --> D
  I -->|Yes| K[Format selected memory as untrusted context]
  G --> K
  K --> L[Attach provenance and add to main model context]
  E -->|No candidates| M[Continue without memory context]
  H -->|Curation failure| N[Use ranked fallback]
  N --> K
```

## Auto tool router

When enabled, and the turn has a text query and configured tools, routing first asks a small LLM selector which tool namespaces/toolsets are needed (up to the router's namespace limit). It then filters to those namespaces and routes individual tools using embeddings and relevance ranking; lexical matching is the fallback if embedding/routing fails. Small selected namespaces may be included whole within size limits. Explicitly preferred tools, tools already used, and tools referenced by recent tool calls are preserved. A runtime tool-search/expansion tool remains available to discover additional MCP capabilities.

The resulting tool list is passed to the main assistant execution. Routing chooses which tools are exposed for the turn; tool approval policy still applies when the assistant calls them. With routing disabled, the configured/static tool policy is used instead.

```mermaid
flowchart TD
  A[Current user request and configured tool catalog] --> B{Auto routing enabled and query/tools present?}
  B -->|No| C[Use configured or static tool policy]
  B -->|Yes| D[LLM selects relevant namespaces/toolsets]
  D --> E[Keep tools from selected namespaces]
  E --> F[Preserve preferred, previously used, and recent-call tools]
  F --> G[Embedding prefilter for MCP groups]
  G --> H[Rank candidate tools by request relevance]
  H --> I{Embedding/routing available?}
  I -->|No| J[Lexical fallback]
  I -->|Yes| K[Include ranked tools and small selected toolsets]
  J --> L[Add runtime tool search/expansion]
  K --> L
  C --> M[Expose resulting tools to main assistant]
  L --> M
  M --> N[Approval policy applies when a tool is called]
```

## Subagent sessions and continuation

Subagents are delegated tool runs, not separate user-facing conversations. The orchestrator can spawn only agents assigned to it. `spawn_subagent` creates a unique invocation ID and a private transcript containing the supplied task/context (and optionally a referenced attachment); it does not automatically copy the parent transcript. The subagent runs with its own model, prompt, tools, memory settings, and bounded execution/round limits.

**Subagents run in parallel.** Neighbouring `spawn_subagent`/`continue_subagent` calls in one model response run at the same time. So do up to eight neighbouring calls of tools that declare themselves read-only and not destructive. Every other call runs alone, in model order, so that Stop has a gate before each action that changes something. A subagent keeps that gate while others run, because its own executor checks the same abort signal before each of its calls. Two follow-ups to the same invocation run one after another, since the second builds on the transcript the first saves. Each result is published as soon as its subagent returns, and the orchestrator's next model round starts once all of them have.

**A subagent can be continued.** The orchestrator calls `continue_subagent` with the returned invocation ID and a follow-up. The server loads the saved private transcript for that invocation and conversation, appends the new follow-up, and runs the same subagent again. Successful runs update that transcript, so the next continuation sees the earlier delegated exchanges. Continuation is scoped to the parent conversation and succeeds only while the original agent remains assigned and available. It does not resume an interrupted in-memory executor; it starts another executor from the durable transcript. The parent can pass new context explicitly.

**A subagent's time limit counts work, not waiting.** `WorkTimeout` (`core/agent/work-timeout.ts`) pauses while the user is asked for an approval, and so does every enclosing limit. After five minutes of work the subagent has to answer with what it has; a minute later it is ended, and the text it had written is returned and saved, so that it can be continued.

## Context during a run

`RunContext` (`core/agent/execution/run-context.ts`) fits the messages before every model request, in chats, channels, scheduled jobs and subagents alike. Each step runs only if the one before did not free enough:

1. Large tool results of older rounds are replaced by a reference (`out-N`) that the session content tools can read.
2. With the `compact` strategy, older rounds are summarized. In a conversation the summary is saved like any compaction, so the next turn starts from it; a subagent's is not.
3. The oldest rounds are trimmed.

Fitting frees room down to 70% of the budget instead of just enough, and never touches the system prompt, because every change to earlier messages starts the provider's prompt cache over. Token estimates are corrected by the counts the provider reports. If a provider still refuses a request as too long, it is shortened and sent once more.

## Conversation folders

`core/tools/conversation-folders.ts` owns two folders per conversation, both deleted with it: `session-content/<id>` for saved tool outputs and `scratchpad/<id>` for files the assistant works on. The scratchpad is a file access root of its conversation only. `HITLGate` lets a file tool call run without approval when every path it names resolves, links included, to a place inside it. The shell cannot be confined to a folder, so its approval does not change. `getWorkingDirectory` decides where relative paths and shell commands start: the project directory, else the scratchpad. The scratchpad's path is in the system prompt and not in tool descriptions, because those lead the prompt cache that conversations share.

## Evals

`apps/server/evals/` holds small tasks that run through the real agent loop with a real model: edits, search, large outputs, a small context window, refused calls, instructions hidden in a file. Code checks each result, and each run reports time, rounds, parallel tools, tokens, cached tokens and summaries. They do not cover tool and memory routing, which happen before the loop. Run them before and after a change to the loop, its tools or its prompts:

```bash
CYNOSURE_EVAL_API_KEY=... pnpm --filter cynosure-server eval --provider anthropic --model <id> --repeat 3 --out results.json
```

Free models of OpenRouter cost nothing. `--free` refuses every other model, and shows the choices when `--model` is missing:

```bash
pnpm --filter cynosure-server eval --free
CYNOSURE_EVAL_API_KEY=... pnpm --filter cynosure-server eval --free --model <id>
```

OpenRouter allows 20 requests a minute to free models, and 50 a day, or 1000 once the account has bought 10 credits. One pass over all tasks takes at least 52 requests, 27 of them for `outgrow-context` and `summarize-own-work`; choose with `--tasks` to stay below 50. Requests are spaced to fit the limit per minute, and the waiting does not count as time of a run. Runs the provider refused are shown as `n/a`, not as failed. Free models are weaker and come and go, so compare only runs of the same model, and use a paid model to judge speed and cache use.

This sends requests to the provider, which costs money for paid models. Data and workspaces are temporary; the user's own data and saved keys are not used. `tests/integration/evals.test.ts` checks the tasks themselves without a model.

## Image, video, and audio in chat

These capabilities use the same conversation, message history, and chat send endpoint; they are not separate conversation types. A user can attach supported image/audio inputs to ordinary turns, and generated media is saved to the conversation's media folder and rendered in the chat transcript. Provider/model capabilities decide which execution path handles a turn.

- **Image input:** attached images are included in the current user message for models that accept image input.
- **Image output:** when the selected model is identified as a dedicated image-generation model, the send handler calls the image-generation API path and saves returned images as conversation media. A follow-up after a generated image can include that image as an edit reference.
- **Video output:** a model advertising video output uses the video-generation API path. Optional attached images can be supplied as frame/reference images; returned video is saved as conversation media.
- **Audio input/transcription:** attached audio is sent as audio content to a model that accepts audio input. Selecting a transcription-output model instead invokes the dedicated transcription path and requires an audio attachment. Voice recording in the browser also has a local Whisper speech-to-text path that transcribes into the composer.

Thus image/video generation and dedicated transcription are specialized branches inside the normal chat send flow. Ordinary multimodal input remains part of the main model turn. The exact path depends on the selected model's advertised modalities and provider support; a model that does not support an attachment modality is surfaced as unsupported by the UI/provider path.

## What a memory document contains

The saved Markdown file is the source of truth. A memory folder (the UI's category/scope) organizes the document and limits which agents or chats can retrieve it. Indexing splits the document into chunks and keeps, per chunk, the original text, its source position, and a search text that prefixes the chunk with its document title and section path. That search text is embedded and BM25-indexed, so every chunk carries its document context; retrieval returns the original chunk as evidence. Embeddings and the lexical index are rebuildable; the Markdown and its revision history remain authoritative.

Where a document belongs is decided in one place, `memory-filing.ts`. Every run with memory write tools and every Dream review gets its guide: the standard layout (`STANDARD_MEMORY_FOLDERS`, also the starter folders), the rules, and the current folders. Change the layout or the rules there, never in a tool or prompt. Moves go through `memory-organize.ts` for both the API and the tools, so a document keeps its identity, revisions and vectors. Folder links use ids, and `syncMemoryFoldersFromFolders` keeps an id when a folder was moved outside the app and its files identify it. Folders of archived projects count as excluded from All Memory; this is derived from the project, not stored on the folder.

```mermaid
flowchart TD
  A[Memory folder / category] --> B[Authoritative Markdown document]
  B --> C[Document identity, revision, and content hash]
  B --> D[Split into indexed text chunks]
  D --> E[Chunk text with source position]
  D --> F[Search text: document title + section path + chunk]
  F --> G[Dense embedding]
  F --> H[BM25 lexical index]
```

A knowledge graph with LLM-extracted entities, facts and per-chunk summaries existed until schema v18. Migration v18 drops its tables, and a one-time startup cleanup restores plain chunk search text in older indexes.

## Messaging channels

Telegram, Discord, and Slack share one agent-turn pipeline; the platform folders only translate between the platform SDK and it. A channel class implements `ChannelProvider` (`base.channel.ts`) and holds a `ChannelSessionState` keyed by the platform's conversation address, the "target": a Discord or Slack channel id, or a Telegram chat id. Per target it tracks the agent override, the last used agent, the turn lock, buffered media, and the reverse map from conversation to target.

For each inbound message the platform builds a `ChannelTransport`, which says how to reply, send, edit, send long text, send images, and show typing, with the platform's message length limits. It passes the transport to `receiveChannelMessage` (`channel-turn.ts`). That function runs commands immediately, holds media sent without text until the next text message, and otherwise runs one turn per target at a time. A turn creates or reuses the target's conversation, plans and executes the agent, and streams previews by editing messages. Tool status lines and HITL prompts go out in order through the turn's send queue. The final reply is split across messages when needed, the turn is persisted, and a title is generated for new conversations. Chat commands (`kill`, `stop`, `new`, `start`, switching agent by name) live in `channel-commands.ts`; platforms only supply bold syntax and the switch-back hint. HITL routing and resolution are shared too (`subscribeChannelHITL`, `resolveChannelHITL`), while the approval buttons themselves are platform-specific. Questions from `ask_user` use the same route; the first message sent while one is open closes it and steers the run (`answerQuestionsByMessage`).

Adding a channel means adding its folder with a `ChannelProvider` class, a transport, a command style, and HITL buttons, then registering the class in `channel-manager.ts` and extending `ChannelType`.

## Artifacts

An artifact is a versioned, standalone page the assistant builds: React component, HTML, SVG, Mermaid or Markdown. Source lives in SQLite (`artifacts` and `artifact_versions`, migration v47) and so does the data artifacts save (`artifact_data`, v53); there is no artifact folder. Artifacts keep their chat and project link (`ON DELETE SET NULL`), so deleting a chat leaves them in the gallery.

Four built-in tools in the `builtin:artifacts` namespace (`core/artifacts/artifact-tools.ts`) create, edit (exact replacements through the file tools' `applyFileEdits`), rewrite and read artifacts. Content is validated before it is saved: React compiles with sucrase and may import only pinned packages, so compile errors and unknown imports return to the model in the same turn. Each result carries `structuredContent.artifact` (`id`, `version`, `title`, `type`), which the chat turns into a card and, for a result that arrives live, opens in the panel. The tools are system auto-approved and allowed in Read Only mode because they only add versions. `ARTIFACTS_PROMPT` joins the system prompt when the tools are offered.

The user can edit the source in the panel's Code tab (`ArtifactCodeEditor.vue`, a textarea over the highlighted text). `POST /api/artifacts/:id/versions` applies the same validation as the tools and saves a new version. Unsaved edits are kept per version in `artifacts.store.ts`, so closing the panel or a new version from the assistant does not lose them.

Whether a page works only shows in a browser. Before a create, update or rewrite returns, `artifact-check.ts` sends `artifact:check` to the windows that follow the chat and waits up to 8 seconds. `ArtifactChecker.vue` opens the version in a hidden frame (or parses the diagram) and posts the errors to `/api/artifacts/checks/:checkId`; they join the tool result. Without such a window, as in scheduled and channel runs, the tool returns at once and makes no claim.

`GET /api/artifacts/:id/versions/:v/render` builds the page (`artifact-render.ts`). A bootstrap script runs first: stand-ins for `localStorage`/`sessionStorage`, theme, and forwarding of errors and `localStorage` changes to the parent with `postMessage`. The saved data is written into the page when it is rendered, because `localStorage` is synchronous; the parent saves changes per key with `PATCH /api/artifacts/:id/data` (`artifact-data.ts` in the web app). Only the viewer saves, not thumbnails or checks.

React pages get an import map for React 18 and the allowed packages. `apps/server/scripts/build-artifact-runtime.mjs` bundles those with Tailwind's Play script (`vendor/tailwind-play`) into `dist/artifact-runtime`, served at `/api/artifacts/runtime/:file`; the server's `dev` and `build` scripts run it when something changed. When an import is not bundled, all packages come from esm.sh with `?external=react,react-dom` instead, so React still loads once. Exports always use the CDN. Sandboxed pages have the origin `null` and no cookie, so the request and login guards let them load this one route, and the request guard refuses scripts from any other API route.

Untrusted code always runs at an opaque origin: the frame is sandboxed without `allow-same-origin`, and the response repeats that with a CSP `sandbox` directive, so a render URL opened as a tab is opaque too. The CSP allows scripts and styles only from the CDN allowlist, scripts also from Cynosure, images from https, and no other connections. This matters because the API has no authentication and Electron exposes a preload bridge to the app origin; `/api/files` never serves HTML for the same reason. The parent accepts messages only from its own frame. Markdown and Mermaid render natively in the panel through the sanitized Markdown renderer. `/export` returns the same page as a standalone download or the raw source.

```mermaid
flowchart TD
  A[Model calls artifact_create or artifact_update] --> B[Validate: compile React, check imports]
  B -->|Fails| C[Error back to the model]
  B -->|OK| D[Save new version in SQLite]
  D --> E[Tool result with structuredContent.artifact]
  E --> F[Chat card; panel opens when live]
  F --> G[Sandboxed iframe loads /render]
  G --> H[CSP sandbox: opaque origin, CDN allowlist]
  G -->|Runtime error via postMessage| I[Fix with AI fills the composer]
  D --> J[Open window runs it hidden]
  J -->|Errors| E
  G -->|localStorage changes via postMessage| K[Parent saves them in SQLite]
```

## Projects

A project is a context that conversations run in, not an agent. Agents decide who does the work and how (model, tools, prompt, sub-agents); a project decides what the work is and where it lives. Any agent, Free Chat included, can work inside any project, and `conversations.project_id` records the membership. Scheduled jobs can carry a `project_id` too, and their runs then start inside the project. A `schedule_create` call made from a project chat binds the new job to that project.

`prepareAgentExecution` resolves the conversation's project and layers it onto the run. The project's instructions are appended to the system prompt. The brief (`project-brief`) and live board snapshot (`project-state`) travel as separate turn-local, untrusted messages, so only the one that changed is sent again. Routing gets a compact projection of the same snapshot. New project chats include project memory by default. Explicit selections are authoritative, including an empty selection. Delegates intersect their assigned and project folders with the parent scope. Five project tools (`project_brief_update` and `project_task_list/get/create/update`) are added and auto-approved. Task updates use a monotonic timestamp for optimistic concurrency. Active claims belong to the working conversation. The project folder (`root_path`) is allowed for file tools only while a tool call runs for that conversation (an `AsyncLocalStorage` scope set by the executor and the HITL gate), and the shell tool uses it as its default working directory.

Dream reviews use the saved folder selection and receive the assistant identity, permitted project folder ID, board snapshot and brief tool. Empty selections skip review. Deleting a project keeps its conversations, jobs and memory folder; it removes only the project row and its tasks.

## Code landmarks

- Conversation initialization and saved config: `apps/server/src/routes/conversations.ts`, `apps/server/src/core/chat/run-config.ts`
- UI overrides/restoration and send payload: `apps/web/src/composables/useChatAgentConfig.ts`, `apps/web/src/composables/useChatMessages.ts`
- Per-turn snapshot/planning: `apps/server/src/core/agent/execution-preset.ts`, `apps/server/src/core/agent/pre-execution/execution-planner.ts`
- Memory/tool routing: `apps/server/src/core/agent/pre-execution/auto-memory-routing.ts`, `apps/server/src/core/agent/pre-execution/auto-tool-routing.ts`, `apps/server/src/core/agent/tool-router.ts`
- Memory documents and retrieval: `apps/server/src/core/memory/parser.ts`, `apps/server/src/core/memory/rag.ts`, `apps/server/src/core/memory/memory-aggregator.ts`, `apps/server/src/db/schema.ts`
- Subagent spawn/continue: `apps/server/src/core/agent/sub-agent-tools.ts`
- Agent loop: `apps/server/src/core/agent/agent-executor.ts` and its parts in `apps/server/src/core/agent/execution/`
- Projects: `apps/server/src/core/projects/` (store, run context, tools), `apps/server/src/routes/projects.ts`, `apps/web/src/views/ProjectDetailView.vue`
- Media dispatch and execution: `apps/server/src/routes/chat.ts`, `apps/server/src/core/chat/media-execution.ts`, `apps/web/src/composables/useWhisper.ts`
- Media storage (Library): `apps/server/src/core/media/` (`media-root.ts` owns the folder and legacy-path fallback)
- Artifacts: `apps/server/src/core/artifacts/` (store, tools, renderer), `apps/server/src/routes/artifacts.ts`, `apps/web/src/components/artifacts/`
- Library: `apps/server/src/routes/library.ts` merges artifacts with the media found by `apps/server/src/core/media/generated-media.ts`; `apps/web/src/views/LibraryView.vue`, `apps/web/src/components/library/`
- Messaging channels: `apps/server/src/core/channels/channel-turn.ts`, `apps/server/src/core/channels/channel-session.ts`, `apps/server/src/core/channels/channel-commands.ts`, `apps/server/src/core/channels/channel-manager.ts`
