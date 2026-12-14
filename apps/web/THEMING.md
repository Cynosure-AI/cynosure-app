# Web theme contract

Each file in `apps/web/src/assets/themes/` defines one palette on the document root, and contains only values. `main.css` registers the colors with Tailwind, and `theme-effects.css` applies the optional `--theme-*` surface and action effects. What values cannot express, such as scan lines and corner brackets, is in `themes/artwork/<id>.css`; a theme without artwork has no such file.

`src/themes/index.ts` is the theme registry: name, icon, light or dark scheme, logo color, search terms and former ids. The preferences store, the boot script that applies the saved theme before the app loads, the theme picker, logos and settings search all read it. Do not compare theme names in components. If a component needs to behave differently per theme, add a field to the registry and read `preferencesStore.activeTheme`. `dark:` utilities follow the scheme.

## Add or rename a theme

1. Add `src/assets/themes/<id>.css` with the palette and a matching `color-scheme`.
2. Import it in `main.css`.
3. Add it to `THEMES` in `src/themes/index.ts`. To rename a theme, change its `id` and list the old one in `formerIds`.
4. Optionally add `src/assets/themes/artwork/<id>.css` and import it after `theme-effects.css`.

The tests fail if one of these is missing.

## Icons and fonts

Both ship with the app, so it works offline. `vite/bundled-icons.ts` collects the Lucide, MDI and Simple Icons names written in `src/` at build time. Write names out in full (`lucide:moon`), because names put together at runtime are not found. The build fails on names that do not exist. Theme fonts are imported in `src/assets/fonts.css`.

## Colors

Use these Tailwind colors in components:

| Intent | Utility examples | Token source |
| --- | --- | --- |
| Canvas, panels, and raised surfaces | `bg-theme-950`, `bg-theme-900`, `bg-theme-800` | `--color-theme-*` |
| Primary and secondary text | `text-theme-100`, `text-theme-300` | `--color-theme-*` |
| Small text, icons, placeholders | `text-ink-secondary`, `text-ink-muted`, `text-ink-faint` | `--color-ink-*` |
| Links and accent text | `text-accent-fg` | `--color-accent-fg` |
| Text on accent fills | `text-accent-on` | `--color-accent-on` |
| Status: text, dots, tints, borders | `text-status-danger`, `bg-status-danger/10`, `border-status-danger/30`, also `success`, `warning`, `info` | `--color-status-*` |
| Status fills with white text | `bg-status-danger-solid`, also `success`, `warning` | `--color-status-*-solid` |
| Kinds of things, such as file types and platforms | `text-hue-teal`, `bg-hue-teal/10`, 13 hues | `--color-hue-*` |
| Text on your own chat messages | `text-user-message-text` | `--color-user-message-text` |
| Rendered quote and code surfaces | shared markdown CSS | `--color-quote-surface`, `--color-code-surface` |

Use a status color only when it means good, bad, careful or in progress, and a hue when it only tells things apart. Do not use Tailwind's own palette (`red-500`, `dark:text-amber-300`): those colors ignore the theme, and ESLint rejects them. Do not fade status text with an opacity. On a `bg-status-*` fill without `-solid`, use `text-theme-950`. The dark themes share the values in `main.css`, and `light.css` overrides them; a theme may set its own.

Buttons come from `BaseButton` and `IconButton` in `src/components/shared/`, which already use the right colors. Text fields and dropdowns come from `TextField`, `TextAreaField`, `SelectField` and `MultiSelect` there; their look is the `field` utility in `main.css`, which is also what artwork should target. Checkboxes are plain `<input type="checkbox">` elements that `main.css` styles, so do not set `accent-*` on them; `--checkbox-fill` and `--checkbox-mark` recolor a single one. Use `accent-action` on any other primary filled control when it should receive the theme's optional gradient or shadow. Its fill and text still come from normal Tailwind classes. App shell, content frame, sidebar, and chat composer have explicit component classes for their optional surface effects.

Keep text contrast at 4.5:1 or higher against the raised surface and on both accent fill steps. `theme-contract.test.ts` checks those pairs, every status color and hue on the surfaces and on its own 10% tint, and white on the solid fills. It also enforces one root rule per palette file.

## Text size and click area

Anything that is read is at least 12px (`text-xs`). Only badges, counters, chart axes and key caps use `text-[11px]`, and nothing is smaller; ESLint rejects `text-[10px]` and below. Decorative text in theme artwork is exempt.

Everything that can be clicked is at least 24px in both directions. When a control should look smaller, add `hit-area` from `main.css`: it enlarges the click area without moving anything. It has no effect on a control that clips its content, such as one with `truncate`; give that one `py-1 -my-1` instead. Links within a sentence are exempt.

## Artwork

Try a palette value or a `--theme-*` variable first. Artwork may style only these classes, so components can change everything else freely:

| Class | Where |
| --- | --- |
| `.app-content` | The panel that holds every page |
| `.app-sidebar`, `.brand-area`, `.logo-text` | Sidebar, its top area and the name in it |
| `.nav-item`, `.active`, `.section-separator` | Sidebar links, the current one, and the lines between sections |
| `.page-header`, `.chat-header-bar` | Title bar of a page and of a chat |
| `.planning-task-toggle` | Tasks button in the chat header, with its count in a `span` |
| `.chat-column`, `.chat-column--empty` | Area behind the messages, and the same in a new chat |
| `.chat-empty-state`, `.chat-empty-icon` | Greeting and logo of a new chat |
| `.water-ripple-field` | The moving background |
| `.recent-agent-chat-pill` | Links to recent chats in a new chat |
| `.chat-composer`, `.chat-composer--temporary` | Message box, and the same in an incognito chat |
| `.chat-user-message` | Your own messages |
| `.accent-action` | Primary buttons |
| `.field` | Text fields and dropdowns |
| `.dt-header`, `.dt-pagination` | Header and page bar of a table |
| `.floating-panel`, `.floating-panel-header` | Search (Ctrl+K) and the task list |

- Start every selector with `[data-theme="<id>"]` and every `@keyframes` name with the theme's id.
- For details inside one of these, use elements, roles and states, such as `.floating-panel [role="option"][aria-selected="true"]`, not further classes.
- Draw on `::before` and `::after` with `pointer-events: none`, and keep patterns away from text.
- Put animations into `@media (prefers-reduced-motion: no-preference)`, and animate only opacity and transform where possible.

The tests read this table. They fail if artwork uses another class or if a class is no longer in a component, so renaming one means changing it here too.
