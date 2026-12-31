# Changelog

All notable changes to Cynosure are documented in this file.

## [Unreleased] — Artifacts

### Added

- **Artifacts:** the assistant can build standalone, versioned pages shown in a
  resizable panel beside the chat: React apps (Tailwind, recharts, lucide-react,
  d3 and other pinned packages), HTML pages, SVG graphics, Mermaid diagrams and
  Markdown reports. New built-in tools `artifact_create`, `artifact_update`,
  `artifact_rewrite` and `artifact_read` (namespace `builtin:artifacts`,
  auto-approved). Includes a version switcher, code view, standalone HTML and
  source download, full screen, and **Fix with AI** for runtime errors.
- **Follow-up edits find the artifact tools:** `expand_available_toolset` also
  finds built-in tools, not only MCP tools, and the router knows that the
  artifact toolset edits existing artifacts. Memory tools still follow the memory
  setting.
- **Edit artifact code by hand** in the Code tab and save it as a new version.
- **Artifact errors reach the assistant:** each new version is opened once out of
  sight in the open chat window, and errors are part of the tool result, so they
  can be fixed in the same turn.
- **Artifacts keep their data:** `localStorage` is saved per artifact, across
  versions and restarts, and can be cleared in the panel. Schema migration `v53`;
  included in backups.
- **React artifacts work offline** and open faster: React, Tailwind and the
  supported packages are served by Cynosure instead of a CDN.
- Artifacts are listed in the **Library** with type filter, search, rename and
  delete. **Edit in new chat** on an
  artifact's page changes it from a fresh chat, also when its own is deleted.
- Artifacts run sandboxed at an opaque origin with a CSP that allows only a CDN
  allowlist. Schema migration `v47`; artifacts are part of the Conversations
  backup module.
- **MCP sign-in with your own OAuth app:** the server form has Client ID, Client
  secret and Scopes fields for services that do not accept automatic
  registration. Gmail, Google Calendar and Google Drive are now under
  **Discover** and use them.
- **MCP public ID file:** services that support it can recognize Cynosure by a
  published file instead of registering each installation.
- **Questions from the assistant:** before or during its work, the assistant can
  ask up to four questions with suggested answers (new built-in tool `ask_user`).
  Pick an option, type your own answer, reply with a message, or skip. Works in
  chats, Telegram, Discord and Slack; scheduled runs and sub-agents never ask.
- **MCP questions:** a server can ask for input while a tool runs, as a form or
  a link in the chat.
- **MCP resources and prompts:** resources are readable through `list_resources`
  and `read_resource`; prompts are in the composer's `/` menu.
- **Remote access:** **Settings → Remote Access** opens Cynosure to your other
  devices through your private Tailscale network and shows the address. No
  environment variable is needed, and public Tailscale Funnel connections are
  refused without a login password. The page also lists other ways, such as an SSH tunnel.
- **Login password:** set one under **Settings → Remote Access** and every browser
  has to sign in; the desktop app does not ask. With a password, the address can
  also be made public with Tailscale Funnel. `--reset-password` removes a
  forgotten one.
- **Desktop shortcut switch:** the global new-chat shortcut can be turned off
  under **Settings → Desktop Application**. It stays on by default, and the
  chosen key combination is kept while it is off.
- **Model picker with prices and abilities:** each model shows its name instead of
  its ID, its price, context size and what it can do, such as understanding images
  or using tools. Filter by type or **Free** (which includes local models), and
  sort by name, price, context or release date. The same picker is used for chat, embedding, transcription and all
  other models, on every screen size. Shift+Enter adds a favorite.
- **Select several at once** in the chat list, Schedules and the Library, as in
  Agents, Memory and project tasks. Shift-click selects a range, Escape clears,
  and the actions appear in one bar. For chats, use **Select** in a chat's menu
  or Ctrl/Cmd-click.
- **Preview while an image or video is being made:** an animated placeholder in
  the requested shape, with the elapsed time, instead of the text "Generating
  image...". It works with OpenRouter's image and video models, OpenAI's image
  generation and Gemini image models.
- **Settings → Models** shows which model does which job beside the replies. Choose
  one **helper model** for chat titles, quick responses, finding tools and
  memories, and schedule conditions; until then the chat's model does them. The
  models for titles, memory selection, summaries and the automatic review moved
  there, and existing choices are kept. Summaries and the review use the chat's
  model unless you choose another, never the helper model.
- **Decision models for tool selection:** an OpenRouter decision model can pick the
  tool groups a message needs, under **Settings → Models**. The planning then no
  longer reads the description of every tool group.
- **Decision models for schedule conditions:** whether a scheduled run should
  notify you can be checked by a model of its own under **Settings → Models**,
  including OpenRouter's fast, cheap decision models, as for memory selection.
- **Decision models for Dream:** with a **Dream check** model under **Settings →
  Models**, chats with nothing to remember skip the full Dream review. Activity
  shows which ones were skipped.
- **The assistant can keep memory in order itself.** `memory_list` shows folders
  and files, `memory_move` moves or renames a file with its history and index,
  and `memory_folder` creates, describes, moves and removes folders. Nothing is
  replaced, only empty folders can be removed, and the standard folders and
  project folders are protected. Dream can also move misfiled entries.
- **Storage used:** **Settings → Backup & Restore** shows roughly how much disk
  space Cynosure takes up, split into uploads, media and artifacts, chats, the
  embedding database and memories.
- **A scratchpad for every chat:** the assistant has a private folder for scripts,
  downloads and intermediate files. File tools work there without asking, except
  in Read Only chats and for tools set to Ask; shell commands follow the same
  rules as before. It is deleted with the chat.
- **Saved tool outputs can be processed with shell commands:** the assistant now
  gets the path of an output that was too large for the context.
- **Long runs summarize their own work.** When a run outgrows the model's context,
  large old tool results are saved as session content and older steps are
  summarized while it works, instead of being dropped. Summaries now also keep
  file paths and what the tools were called with.

### Changed

- **Resetting a chat's settings moved to the composer.** Instructions written for
  a chat now have a chip like the other changes, and **Reset all** appears once
  two settings differ. The **⋯** menu no longer has Reset, the list of changes or
  the dot. Reset (`/reset` too) keeps the chat in its project and asks before it
  replaces instructions you wrote.
- **Save to Cyno:** changes in a Cyno chat can become its defaults, as with other
  agents. The **⋯** menu shows what is saved first, and offers this and **Save as
  New Agent** only when something was changed.
- The model list says that a model picked in a Cyno chat becomes Cyno's model.
- **Without a project directory, shell commands start in the chat's scratchpad**
  instead of the folder the server runs in. Relative paths in file tools now start
  in the same place as shell commands.
- **Reset Data** also deletes scratchpads and saved tool outputs when it removes
  conversations.
- **Read-only tools run at the same time** when the assistant calls several in one
  step, up to eight at once. Everything that changes something still runs alone
  and in order.
- **One refused call no longer blocks the whole step.** Read Only blocks only the
  calls that change something. When you deny a call, the reads of that step still
  run, and its other changes do not.
- **Settings is a page:** it fills the content area instead of opening in a window,
  and its sections replace the app navigation in the sidebar while it is open.
  **Back** or Escape returns to where you were. Links to settings stay the same.
- **Simpler settings, with the rare ones folded away:**
  - The Settings menu has four groups: Personal, AI, Tools & connections, and
    Access & data. **Tools** is now **Tool permissions**.
  - Options few people need are under **Advanced**, which shows how many you
    changed. The settings search still finds and opens them, also by their
    technical names.
  - **Agents:** the General tab shows name, avatar, description, instructions and
    model. The reasoning level and internal name moved to Advanced. Tools are a
    choice between **Automatic** and **Only tools I choose**.
  - **Memory:** the page shows whether memory search is ready, and the model only
    when you want to change it.
  - **Voice:** one line shows whether the model is downloaded. Model size and
    precision are under Advanced.
  - The chat's **+** menu has the switches for automatic tools and memory on its
    Tools and Memory pages, and each permission mode says what it does.
  - Plainer names, such as **Instructions** (was System Prompt), **Improve memory
    search results** (was Retrieval Reranker) and **When a chat gets too long**
    (was Context Strategy). Nothing you set has changed.
- **Shorter, cleaner project briefs:**
  - Briefs written by agents and Dream are limited to 3,500 characters and can no
    longer contain task IDs. Your own edits keep the 6,000 limit, and existing
    briefs stay as they are until the next update.
  - **Refresh brief** resolves the warnings shown above the brief, corrects a draft
    that breaks the rules, and shows a spinner while it works.
  - Moving a task no longer sends the unchanged brief to the model again.
  - Words such as `base64` or `node22` are no longer reported as unknown tasks.
- **Clearer tool permissions: Read Only, Ask, Auto, Full Access.**
  - **Ask** is the former Auto: it asks before every change. It is the default.
  - **Auto** is new and replaces Edit. Local changes run; a model reviews shell
    commands, deletions, overwrites and anything that reaches other services, and
    asks you when in doubt, with its reason. Choose its model under
    **Settings → Models**; by default it is the chat's model.
  - **Read Only** can now run read-only shell commands such as `git log`.
  - Agents that auto-approve all tools are held to Read Only during a run too, and
    the selector shows that they otherwise have Full Access.

  Chats in the former Auto and Edit modes become Ask chats. The API value `auto`
  has the new meaning, `ask` is new and `edit` is gone. Older backups are
  converted on restore. Schema migration `v51`.
- **Stricter read-only check for shell commands:** options and variables that make
  a reading command write files or run other programs now ask. So does reading
  outside the project, the scratchpad and the folders under File Access.
- **More of a chat is read from the provider's prompt cache**, which makes long
  chats cheaper:
  - OpenRouter gets the chat's ID as `session_id`, so a chat stays with one
    provider and its cache.
  - Memory, project and planning context stays in the chat history instead of
    disappearing on the next turn, which made the whole previous turn count as
    new. Unchanged context and excerpts given earlier are not sent again.
  - Claude models on OpenRouter now cache tool rounds in every turn.
  - Old images leave the context three at a time instead of one by one.
  - The context ring's tooltip shows how much of the last reply's input came from
    the cache, if the provider reports it.

  Schema migration `v50`.
- **Moving memory items** shows the folders as a searchable tree with your current
  folder marked. The full path of the chosen folder stays visible, and nothing
  moves until you confirm. A failed move is now reported in the dialog.
- **Scheduled reports no longer interrupt a chat** on Telegram, Discord or Slack.
  They wait for an answer in progress (ten minutes at most), are headed ⏰ with
  the schedule's name, and appear in the active chat as a marked note instead of
  as something the assistant said there.
- **Schedules run with the current settings of Cyno or their agent.** A schedule
  Cyno created in a chat used to keep a copy of that chat's model, prompt, tools
  and memory. Existing ones keep theirs until you choose **Use current settings**
  in the schedule. `POST /api/cron-jobs` no longer takes `executionConfig`.
- Sub-agents can no longer use `schedule_wait`, which paused the main agent's
  chat.
- **One set of rules for where memory goes.** Chats, agents and Dream share the
  same filing guide and see the actual folders with their paths and
  descriptions. Before, the rules disagreed (health was in two places) and new
  folders could appear next to ones that already fit. Who you are goes to
  `User`, or stays in `People/<name>` where an older install has that.
- **Project memory follows the project.** Renaming a project renames its folder,
  archiving takes it out of All Memory until the project is restored, and the
  form offers a new folder, an existing one or none. A missing folder can be
  created in the project's **Memory** tab.
- **Memory folders moved or renamed outside the app** keep their description,
  project link and index when their files identify them.
- **Project task notes show their Markdown formatting**, on the cards and in the
  task editor, where **Edit notes** switches to the text.
- **The tool list of an agent is reworked:** each tool shows its description, the
  whole row opens a group, and approvals read **Allow** or **Ask**. It no longer
  slides over the page header while scrolling.
- Checkboxes look the same everywhere and their check is readable in every theme;
  it was white on yellow in Netrunner.
- Checkboxes in lists are always visible instead of only on hover.
- **Image, video and transcription models start right away.** They skip automatic
  memory and tool selection, which chat results from these models never used.
- The moon on chats that Dream is reviewing is larger, with a soft glow and a
  twinkling star.
- **Deleting a chat asks first.** The sidebar used to delete it right away.
- **Saving works the same everywhere.** Agents, schedules, channels, MCP servers,
  project settings and Memory documents show one bar with **Save** and **Discard**
  once something changed, and Ctrl/Cmd+S saves. All Memory settings now save as
  soon as they change.
- **Composer "+" menu:** split into **Attach** and **Chat setup**. Tools, memory
  and sub-agents that differ from the agent's defaults are shown as chips below
  the composer; **×** returns one to its default.
- **Status colors follow the theme.** Success, warning and error colors, file
  types and activity use the same shades on every page and stay readable in the
  Light theme, where many were too pale.
- **The Cyberpunk theme is now Netrunner**, with blue-black surfaces and cyan
  signal accents. If you had Cyberpunk selected, you are switched automatically.
- **The server listens on `127.0.0.1` by default** instead of all interfaces.
  Set `HOST=0.0.0.0` to allow other devices on your network again.
- **Other websites can no longer call the API or WebSocket** from your browser.
  To open Cynosure by a hostname (reverse proxy, `.local`), add the address to
  the new `CYNOSURE_ALLOWED_ORIGINS`. Tailscale has its own setting.
- MCP connections support the 2026-07-28 protocol and fall back to earlier
  versions. All servers now share one OAuth redirect URL,
  `/api/mcp/oauth/callback`; existing sign-ins keep working.
- Sub-agents called in the same response now run at the same time instead of one
  after another. Each row of the delegation card shows its own live status and
  result.
- The media library's code no longer uses the name "artifact": `core/artifacts`
  is now `core/media`, `<data>/artifacts` moves to `<data>/media` on first
  start, migration `v46` rewrites stored paths and renames the content-block key
  `artifactId` to `mediaId`, `POST /api/chat/artifacts/resolve` is now
  `/api/chat/media/resolve`, and the activity kind `artifact` is now `media`
  (the old value is still accepted). Old file links and backups keep working.
- An open todo list no longer fails an ordinary chat: the reply is kept, and the
  model is reminded once, with the open tasks named. `/goal` still has to finish
  its list.
- The model's reasoning is sent back between tool rounds and on later turns
  (OpenRouter, Requesty, OpenAI, xAI, Anthropic). Schema migration `v49` stores
  it with each reply and removes todo lists that never got a task.
- At the tool-round limit the model answers with what it has instead of ending
  in an error, and a reply that reaches the output limit is kept and marked.
- **Icons and fonts ship with the app** instead of loading from Iconify and Google
  Fonts, so the interface works offline.
- The reasoning level, the activity filter and the schedule frequency open on
  click instead of on hover.
- **Buttons share one look:** the same kind of button now has the same size,
  color and disabled state on every page. Confirming a deletion is always solid
  red, and a main button that cannot be used yet is grey.
- **One name per thing:** Cron, Schedules and Scheduled Jobs are now all
  **Schedules**, Memories is **Memory**, and Tools (MCPs) is **Tools**; MCP
  servers are where extra tools come from. The page moved to `/schedules`; old
  `/cron` links still work.
- **Artifacts and the Library are one page.** The Library shows artifacts, images,
  videos, audio and files together or by tab, plus your uploads, and can be
  narrowed to a project. Generated media is listed under its chat's title instead
  of a number. Old links still work.
- Tabs can be changed with the arrow keys, and the selected one stays in view on
  phones.
- **New chat is its own entry in the sidebar**, and **Chat** returns to the chat
  you had open last. Chat used to start a new one and switch the agent to Cyno.
  A new chat keeps the selected agent, and stays in the project when started from
  a project chat. On phones the button is also in the chat header.
- **MCP Servers and Tools are now sections of Settings**, and the settings search
  finds them. Old links and bookmarks still work. Searching lists the best match
  first and leaves out loose matches when there are exact ones.
- The browser's Back button closes an open MCP server or channel in Settings, and
  closing Settings returns to the page you came from.
- **Notifications appear above Settings and dialogs** instead of behind them.
- **All pages share one header:** the title, search, buttons and tabs are always
  in the same place, and the header stays visible while you scroll.
- **Memory has tabs** for Folders, Recent and Trash, instead of two buttons.
- The search on the Artifacts page is always visible.
- **Every confirmation looks and works the same**, including unsaved changes and
  risky tools, which used the browser's own box. Errors appear in the question, so
  you can try again. Deleting project tasks now asks first.
- **Text fields and dropdowns share one look and behavior.** Long lists have a
  search, typing jumps to a match, every search field has a clear button, and
  passwords and keys can be shown.
- **Small text is larger and small buttons are easier to hit.** Text is at least
  12px, badges and counters 11px (some were 8px), and everything you can click
  reacts within at least 24px.

### Fixed

- **The assistant could read Cynosure's API keys without asking**, through
  `web_fetch` on Cynosure's own address or a shell command on its database, so a
  manipulated web page could have made it send them away. `web_fetch`, the file
  tools and shell commands that name these files are now refused in every mode.
- **Chats were marked as changed although nobody changed them:** after automatic
  tools used a tool, with an agent that has no model of its own, or after its
  defaults were edited. Saving such a chat to its agent also wrote those values.
- **Reconnecting to the server** no longer puts an open chat back to the defaults.
- **Attached videos reach the video model.** They were read as text, which
  destroyed them, and then left out of the request, so the model made an
  unrelated video. Models that cannot take the video now say so before a paid
  job starts. Public video links in the message work as source videos too.
- **Attached images could be hidden from the assistant.** With six or more images
  in a message, it saw only the last few. It now sees all images of the message
  it answers and all images a tool just returned; only older ones are left out.
- **A complicated search pattern could freeze Cynosure.** `file_grep` and
  `session_content_grep` now stop such a search after 10 seconds, and everything
  else keeps running meanwhile.
- **Sub-agents and scheduled jobs could outgrow the model's context** and fail,
  because they had no limit. They now fit it like chats do.
- **Token estimates were too low for JSON and similar text**, so a request could
  be refused as too long. The estimate now follows the provider's own counts, and
  a refused request is shortened and sent once more.
- **Long runs used the prompt cache badly**, because the context changed in almost
  every step once it was full. It now changes rarely.
- **Sub-agents lost their work at the time limit**, which also ran while they
  waited for your approval. Waiting no longer counts, and at the limit they report
  what they have.
- Cyno's Advanced tab was empty; it now has the reasoning level.
- Two column headers in the Memory list overlapped, and the top folder was
  described as holding only unsorted files.
- **Summaries of long chats** failed when the provider chosen for them was
  removed, or when only its default model was chosen. They now use the chat's
  model or that default.
- **The Activity Log keeps its place while you scroll.** Every few seconds it
  shrank back to its first entries and jumped up, and **Refresh** spun on its own.
  Filtered to one type, such as Chats, it also ended after 30 entries, and the
  counts in the filter menu grew while scrolling.
- **Scheduled reports are no longer lost after `/new`.** A report finishing
  before your next message had no recipient and was dropped.
- A notification or report arriving while the assistant was using a tool could
  make it lose that tool's result in later answers.
- Editing your own message, and file names on it, were white on a light bubble in
  Monochrome and Industrial. The switch knob was invisible in Monochrome, and the
  Dream Mode text unreadable in Light.
- **Unsaved edits are no longer lost.** Project settings were reset while typing
  when the project changed elsewhere, for example by an agent, and leaving the
  page or a Memory document dropped edits without asking.
- **The Library lists only files that were generated.** It also counted
  screenshots, downloaded files, search results and any document whose path was
  mentioned in a chat. Images from generation tools that call themselves
  read-only are now recognized, and files that no longer exist are left out.
- The link of a deleted chat opens a new chat instead of an empty one that could
  not be sent to.
- **Menus behave the same everywhere:** Escape, arrow keys and clicking outside
  work in all of them, and they stay inside the window. Escape did nothing in the
  account menu, the chat "…" menu, the composer's "+" menu and a chat's
  right-click menu.
- Links in the memory editor have their own small form. The old one did not work
  in the desktop app, and text typed after a link became part of it.
- The history of a new memory document can be opened without reopening it, and
  restoring a revision warns about unsaved changes.
- Details of an MCP server under **Discover** open as a regular dialog: it closes
  with Escape and no longer leaves the sidebar usable beside it.
- On phones, the channel list shows each channel's name again, and its Delete
  button is no longer an invisible spot in the middle of the row.
- On phones, tapping the current section in the settings list opens it. Tapping
  **General** right after opening Settings did nothing.
- Closing Settings returns the focus to where it was, and Tab stays inside.
  Settings no longer shows two close buttons in wide windows.
- The choices next to **Allow** in an approval work with the keyboard.
- Escape in a full-screen artifact closes an open menu or dialog first.
- The buttons above the memory folders no longer cover the folder path in medium
  windows, and the Activity search field is no longer squashed on phones.
- A failed deletion of an agent or channel no longer goes unnoticed.
- **Scheduled jobs keep their month:** opening and saving a job with a schedule
  like `0 9 24 12 *` turned the yearly run into a monthly one.
- Arrow keys skipped dropdown options such as "None" and got stuck on a model
  that was also a favorite. Long lists were cut off in some dialogs.
- Escape closes only the topmost dialog, and now also works in the dialogs for a
  new scheduled job and a new channel.
- Clicking a field's label focuses the field, and screen readers announce the
  label, hint and error.
- Renaming a chat from the global chat list selects the title right away, and
  **Delete** is disabled there for pinned chats, which the server refuses to
  delete.
- Theme previews in **Settings → Appearance** show each theme's real colors, and
  Monochrome has its icon again.
- Errors when renaming or saving a chat are shown in red.
- Trimming a long run could drop the original request after a follow-up or a
  denied tool call.
- After a compaction, interrupted tool calls were replayed without a result, and
  attachments of earlier messages were missing.
- Anthropic and Gemini ignored the thinking settings and Stop. Newer Claude
  models also rejected the automatic tool and memory selection.
- Tool calls without arguments failed on some models.

## Memory System 3.0 — 2026-09-15

**Commit:** `051de286d2f4652126e51906bf88afd932f28797` — _Merge branch 'rework/memory-system-3.0'_
**Author:** Andreas Hagen · **Date:** 2026-09-15
**Scope:** 35 files changed, 1483 insertions(+), 226 deletions(-)

### Subsequent changes

- **October 5:** Removed Deep Research for memory documents, the Analysis sidebar,
  the knowledge graph, and retrieval based on generated summaries, keywords, or
  extracted facts. Migration `v18` drops the analysis tables. Startup cleanup
  removes old analysis entries from the search index and rebuilds search text
  from source chunks, document titles, and section paths.
- Memory retrieval now combines vector search and BM25 over those chunks, with
  optional reranking. Cross-folder file search matches names and folder paths
  and offers a semantic search mode for indexed content. Failed indexing jobs
  can still be dismissed individually or in bulk.
- **October 29:** Removed the live chunk counter and its WebSocket progress events
  from chat attachment uploads. Upload cancellation remains available.

### Original changes

The September merge introduced **multi-representation chunks**. Each indexed
chunk could be found through its raw text, a generated summary, its keywords,
or its extracted facts. Retrieval returned the original chunk as evidence.

#### Added

##### Memory analysis (summaries)

- Deep Research now extracts a **1–3 sentence summary per source chunk** in the
  source language, alongside the existing tags, entities, and relationships.
- New `summary` column on `memory_knowledge_text_units` (schema migration `v2`).
- Summaries are reused across document revisions when the chunk text hash is
  unchanged, so re-indexing does not pay for another model call.
- Extraction now fails with `MEMORY_ANALYSIS_SUMMARY_MISSING` if any chunk ends up
  without a summary, and resume checkpoints only count a chunk as complete once
  its summary is present.
- Pipeline/prompt versions bumped: `knowledge-v4.1.0 → knowledge-v4.2.0`,
  `deep-research-v5 → deep-research-v6`.

##### Multi-representation retrieval

- New `representationType` (`raw` | `summary` | `keywords` | `fact`) and
  `sourceChunkId` columns on vector tables, with automatic column backfill for
  existing tables.
- `withSearchAnalysis()` replaces `withSearchKeywords()`, writing summary and
  keywords into one replaceable retrieval surface without touching the embedded
  source text.
- New `collapseChunkRepresentations()` groups search-only hits back onto their
  authoritative raw chunk using reciprocal-rank contributions, so a chunk found
  through several representations ranks higher without mixing dense and BM25
  score scales.
- Retrieval now searches a 4× wider candidate pool before collapsing, and reports
  `matchedRepresentations`, `matchedBy`, `matchedFacts`, and `sourceChunkId` on
  every retrieved chunk.
- Fact projections are indexed as searchable statements (subject + predicate +
  object, plus the evidence note).

##### Memory file search

- New `GET /api/memory-folders/file-search` endpoint performing **cross-folder**
  search over file names, folder paths, tags, and chunk summaries, with
  `matchedFields` reporting which surface matched and a deterministic relevance
  ranking (exact name → prefix → name → tag → summary).
- The document list search box now switches to a global results table showing
  folder, path, modified date, and searchability; clicking a result opens the
  document in its own folder.

##### Document analysis sidebar

- New `GET /api/memory-folders/:id/files/:fileName/analysis` endpoint returning
  per-chunk summaries, tags, and extracted relationships/entities, with a
  `current` / `needs_refresh` / `not_analyzed` status.
- The memory document editor gained an **Analysis rail** (side-by-side on large
  screens, toggleable overlay on small ones) showing chunk summaries, tags, and
  extracted knowledge, plus a stale-analysis warning.
- `analysisStatus` added to file status responses; the Deep Research action now
  reads **"Refresh analysis"** with a refresh icon when analysis is stale.

##### Attachment upload progress

- Staging a chat attachment now streams `attachment:stage-progress` WebSocket
  events with chunk counts, and accepts an `AbortSignal`.
- The composer shows live `n / total chunks` progress and turns the remove button
  into a **Cancel** action while an upload is in flight.
- Aborted or failed staging cleans up the materialized files and any partially
  indexed chunks.

##### Background job failure visibility

- Failed and dead-lettered memory index jobs are surfaced in the document list
  with their error message, individually dismissible or clearable in bulk.
- New `DELETE /api/memory-folders/jobs/failures` endpoint (optionally scoped by
  `folderId`) permanently removes acknowledged failures so they do not
  reappear after a reload.

#### Changed

- Folder actions (add subfolder, rename, delete) are grouped behind an ellipsis
  menu instead of three always-visible icon buttons.
- Deleting a folder now records its documents as deleted via
  `markMemoryFoldersDeleted()`, so folder cascades appear in document history.
- Memory file status is computed by a shared `listMemoryFiles()` helper, and
  "deep researched" now requires the analysis to be newer than the active
  knowledge run.
- `upsertFileIndex` is exported as `upsertMemoryFileIndex`; tags are no longer
  cleared on content change (stale analysis is tracked explicitly instead).
- Knowledge projections are marked as their own authoritative `raw` rows rather
  than search-only views.
- Retrieval timeline copy updated to describe representation-based search
  ("Searching memory representations", "Matched via raw + summary + fact").
- `post()` in the web HTTP client accepts an `AbortSignal`.

#### Fixed

- LanceDB appends no longer fail when a batch omits metadata columns that exist
  in the table — defaults are backfilled per row.
- Memory file statistics no longer count summary/keyword/fact projections as
  separate chunks.
- Stale knowledge sources are no longer deleted on every content-hash change;
  refresh is driven by explicit analysis status.
- Aborted attachment uploads no longer leave orphaned files or chunks behind.

#### Tests

- New integration test: `apps/server/tests/integration/memory/memory-folder-search.integration.test.ts`.
- Extended coverage for retrieval policy (`withSearchAnalysis`), revision
  cascades (`markMemoryFoldersDeleted`), deep-research extraction, knowledge
  indexing, and index jobs.
- New web tests for the analysis rail and the folder options menu.
