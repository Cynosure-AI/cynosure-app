# UI roadmap

Agreed plan for making the web UI consistent, easier to maintain and easier to use. Work through the steps in order; each one can ship on its own. Tick items as they land and add short notes where the outcome differs from the plan.

Measurements are from the review on 2026-12-13 (commit `212a2751`).

## Step 1: Theme registry and offline assets

- [x] One theme registry that the store, boot script, theme picker, branding, settings search and tests read
- [x] Theme previews use the real palette (5 of 8 had drifted)
- [x] Light/dark comes from the theme's scheme, not from lists of theme names
- [x] Icons are bundled (with the icon host blocked, the chat page showed 0 icons)
- [x] Fonts are bundled
- [x] Small fixes: undefined `text-status-error`, missing Monochrome icon, Agents header overhang, unused logo animation CSS and unused theme tokens

Notes: the registry is `src/themes/index.ts`, and the icon and boot-script plugins are in `vite/`. No further themes are planned. Only a project icon set through the API that the app does not use itself still loads from Iconify.

## Step 2: Shared components

Build each component, then migrate screen by screen.

- [x] `Menu` / `Popover`: one implementation for positioning, outside click, Escape and arrow keys. About a dozen components did this themselves. Escape did nothing in the account menu, chat "…" menu, composer "+" menu and chat right-click menu
- [x] `Button` and `IconButton` (535 buttons used 397 class combinations)
- [x] `TextField`, and `Select` in place of the 38 native selects
- [x] `ConfirmDialog` in place of the 6 `window.confirm` calls and about 18 hand-built dialogs
- [x] `PageHeader` with slots for search, actions and tabs (copied into 15 views, with different heights and title positions)
- [x] One z-index scale (19 different values were in use)

Notes on the menu: use `Menu` with `MenuItem` for actions and choices, and `PopoverPanel` for anything else that floats next to a button. Both are in `src/components/shared/`, with the behaviour in `popover.ts`. Chat rows share `ChatActionsMenu`. `HoverMenu` is gone, so the reasoning level, activity filter and schedule frequency now open on click. The `/` command list still positions itself. `z-popover` is the first named layer of the z-index scale.

Notes on the buttons: use `BaseButton` for buttons with text (pass `to` for a link) and `IconButton` for icon-only ones, where `label` is required. Their `type` defaults to `button`, so a button that submits a form needs `type="submit"`. 224 plain `<button>` elements remain. Most are list rows, cards, tabs, switches, filter chips and text links, which are not standard buttons. View toggles still have their own styles, and so do the approval dialog's deny and split Allow buttons. Buttons and fields are both 36px high by default.

Notes on the fields: put a `TextField`, `TextAreaField`, `SelectField` or `MultiSelect` into a `FormField`, which shows the label, hint and error and links them to the control without ids. Use one control per `FormField`. `class` on a field only sizes it; everything else goes to the input. `SelectField` replaced `CustomSelect` and all native selects, and opens in a `PopoverPanel`, so scrolling areas and dialogs no longer cut the list off. `AgentSelect` and `ProviderModelSelect` build on it, with its slots `option`, `toolbar`, `details` and `empty` for lists that need more than a label and a tag. Every model choice uses `ProviderModelSelect`, also on phones and in onboarding; its parts are in `src/components/shared/model-picker/`, and what they say about a model comes from `src/utils/model-summary.ts`. Both cron forms share `CronScheduleEditor`. The table's quick editor is now a `PopoverPanel` too. Tests find and operate fields with `src/test/fields.ts`. Still separate on purpose: the composer, message editing, the inline rename fields, the command palette, the approval dialog's input, and the search boxes in the chat, the tool picker and the folder picker.

Notes on the questions: call `askConfirm()` from `src/composables/useConfirm.ts`, or `askDiscard()` for unsaved changes; both resolve to true or false, and `ConfirmDialog` is mounted once in `App.vue`. Pass the work as `action` when it can fail: the dialog stays open meanwhile and shows the error. ESLint's `no-alert` blocks the browser's own dialogs, as `window.prompt` does not work in Electron. Tests answer questions with `src/test/confirm.ts`, mounted after the page. Still separate on purpose: the data reset (typed confirmation), the changed embedding model (three choices) and the MCP sign-in.

Notes on the page header: every page starts with `PageHeader` inside its scrolling container. Put search and buttons into `actions`, with the primary button last, and a `TabBar` into `tabs`. `backTo` and `backLabel` make it the header of a detail page, with `icon`, `badge` and `description` slots; messages below the title go into the default slot. Keep descriptions to one short sentence and longer explanations on the page itself, because the header is sticky. Search fields in it use `flex-1 sm:w-72 sm:flex-initial`, so they shrink before the buttons do. Themes style it through `.page-header`. Still separate on purpose: the chat header, the slim bar above a single artifact, and the settings dialog with the channel editor in it.

Notes on the layers: the scale is in `src/assets/main.css` and gives classes such as `z-sticky`, `z-dialog` and `z-popover`; CSS uses `var(--z-index-…)`. Within one component use only `z-0`, `z-1` and `-z-1`; ESLint rejects other numbers in templates. Dialogs lie in the order they opened, so `layer="nested"` is gone. `useDialog()` in `src/composables/` does that and handles Escape, Tab and focus. `ModalDialog`, Settings and the image preview use it, and any other full-window dialog should too. The command palette has its own layer and keyboard handling.

## Step 3: Navigation and naming

- [x] Settings, MCP Servers and Tools in one place, all found by settings search (searching "mcp" or "tools" missed both pages)
- [x] Sidebar "Chat" returns to the last chat; "New chat" is its own button ("Chat" started a new chat and reset the agent to Cyno)
- [x] Library "Generated" lists only generated files (it guessed from words like "saved" next to any path)
- [x] One name per thing: Schedules (was Cron / Scheduled Jobs; one execution is a scheduled run), Memory ("memories" only for counted items), Tools, and MCP servers as their source (never "MCPs")
- [x] Artifacts and Library are one page, the Library, with the Artifacts layout and a tab per kind
- [x] Split the composer "+" menu into "Attach" and "Chat setup", with active choices shown as chips

Notes on the composer: `useComposerChips` decides which chips the tab below the composer shows: the project, the MCP servers of a new chat, and each setting the user changed that has no button of its own. A click opens its page of the "+" menu (or the instructions editor) and × restores the default (`resetChangedField`). "Reset all" appears once two settings differ. A new setting needs a `ChatSettingKey` in `shared/index.d.ts` and on the server (`CHAT_SETTING_KEYS`), an entry in `PRESET_FIELDS` and `SETTING_LABELS` in `useChatAgentConfig`, and a chip in `useComposerChips`.

Notes on Settings: a section is an entry in `categories` in `SettingsView.vue`, with its searchable parts in `sections`. Set `fullPage` for long sections, so a search lists their parts as links. What is open inside a section is in the address (`?server=`, `?channel=`, `?panel=`), and its editor uses `PageHeader` with `embedded`. Sections report unsaved changes with `dirty-change`, and Settings alone asks before they are lost. Link by route name (`settings-mcp`, `settings-mcp-server`, `settings-tools`, `settings-channels`).

## Step 4: Selection, undo and saving

- [x] Multi-select in Chats, Schedules and the Library, with Shift-click ranges and one shared action bar (was only Agents, Memory and project tasks)
- [x] Row checkboxes visible without hovering
- [x] Deleting a chat asks first (the sidebar deleted immediately). Replaces the planned undo
- [x] One way of saving: simple settings save instantly, editors use one sticky save bar

Notes on selecting: a list that can be selected uses `useSelection(order)` with `SelectionCheckbox` in each row and `SelectionBar` last in the scrolling content. Pass the ids in the order shown, so Shift-click ranges match what is on screen. Items hidden by a filter stay selected, but actions only touch `visibleIds`. Bulk actions go one item at a time and `remove` each finished one, so a retry after an error continues with the rest. Sidebar chats share one selection (`useChatSelection`) across all their lists and show checkboxes only while selecting.

Notes on saving: a setting that stands on its own saves on every change, goes back to the saved value if that fails, and shows `SettingsPersistenceStatus`. A form with several fields shows `SaveBar` last in its content and calls `useUnsavedChanges`, which asks before the page is left. Inside Settings, emit `dirty-change` instead, because Settings asks. Dialogs and forms that add something keep their own buttons. Delete chats only through `useDeleteChats`.

## Step 5: Remaining colours and theme artwork

- [x] Status colours for backgrounds and borders, not only text
- [x] Replace fixed Tailwind palette colours (661 uses in 85 files), including the 55 or more pale texts that had no light-theme variant
- [x] Lint rule against fixed palette colours
- [x] Split `theme-decorations.css` (891 lines) per theme and document a small set of supported hooks
- [x] Larger small targets and text (Tools: 35 of 59 controls under 24px; Activity: 33 of 46 text items under 12px)

Notes on the colours: `status-*` says how something is doing, `hue-*` tells kinds of things apart (file types, platforms, activity), and `status-*-solid` is for fills with white text; `THEMING.md` has the table. One class serves text, dots, tints and borders in every theme, so `dark:` pairs are not needed. ESLint rejects palette colours with a number. Still fixed on purpose: the paper documents in `DocumentTypeArt`, project and artifact type colours, the thinking levels, and white on images and dialog backdrops. Switches take `color="success"` or `"warning"`, dialogs `icon-color="danger"` or `"warning"`, and `BaseButton` has a `success` variant for allowing what an agent asks for.

Notes on the artwork: each theme's is in `src/assets/themes/artwork/<id>.css`, and palette files hold only values. `THEMING.md` lists the classes artwork may style, and the tests hold it to that list.

Notes on text and targets: the rules are in `THEMING.md`. Text that is read is 12px, badges, counters, chart axes and key caps are 11px, and ESLint rejects anything smaller in class names. Controls are at least 24px to click: `ToggleSwitch`, the `DataTable` headers and `ApprovalModeControl` do this themselves, others use the `hit-area` class. Checked on about 40 screens and states at 1280 and 390px: no control stays below 24px except links within a sentence and, in Blackwall on phones, the last × in the tab below the composer. Most dialogs were not opened in that check. The context ring shows its number without "%", and the usage chart shows as many dates as fit. Still small on purpose: the decorative text in Blackwall's artwork.

## Step 6: Simpler pages

- [x] Settings menu in four groups (was one list of 15 entries)
- [x] Settings few people need are folded away, and the settings search opens them
- [x] Names that say what a setting does, not how it is built
- [x] Agent tools as a choice between automatic and selected (an agent with automatic tools showed "0/25 enabled")

Notes on folding: use `AdvancedSection` for settings most people never need. Pass `changed`, the number of settings inside that differ from the default, so that a folded section does not hide them, and `open` when the settings search asks for something inside. Do not fold anything that has to be set up before a feature works, or an error. There is deliberately no switch between a simple and an expert interface: everybody sees the same pages, and help texts fit for all.

Notes on wording: name a setting after its effect, and put the technical term into `terms` in `SettingsView.vue`, so that a search still finds it. A description is one or two sentences: what it does for the user, then what it costs or sends elsewhere.

Notes on Settings: each entry in `categories` has a `group` from `categoryGroups`.
