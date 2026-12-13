# Web theme contract

Each file in `apps/web/src/assets/themes/` defines one palette on the document root. Theme files contain values; they do not select Tailwind utilities or individual components. `main.css` registers the colors with Tailwind, `theme-effects.css` applies optional component surface and action effects, and `theme-decorations.css` holds artwork such as scan lines and corner brackets.

`src/themes/index.ts` is the theme registry: name, icon, light or dark scheme, logo color, search terms and former ids. The preferences store, the boot script that applies the saved theme before the app loads, the theme picker, logos and settings search all read it. Do not compare theme names in components. If a component needs to behave differently per theme, add a field to the registry and read `preferencesStore.activeTheme`. `dark:` utilities follow the scheme.

## Add or rename a theme

1. Add `src/assets/themes/<id>.css` with the palette and a matching `color-scheme`.
2. Import it in `main.css`.
3. Add it to `THEMES` in `src/themes/index.ts`. To rename a theme, change its `id` and list the old one in `formerIds`.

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
| Status text | `text-status-success`, `text-status-warning`, etc. | `--color-status-*` |
| Rendered quote and code surfaces | shared markdown CSS | `--color-quote-surface`, `--color-code-surface` |

Buttons come from `BaseButton` and `IconButton` in `src/components/shared/`, which already use the right colors. Text fields and dropdowns come from `TextField`, `TextAreaField`, `SelectField` and `MultiSelect` there; their look is the `field` utility in `main.css`, which is also what theme decorations should target. Use `accent-action` on any other primary filled control when it should receive the theme's optional gradient or shadow. Its fill and text still come from normal Tailwind classes. App shell, content frame, sidebar, and chat composer have explicit component classes for their optional surface effects.

Keep text contrast at 4.5:1 or higher against the raised surface and on both accent fill steps. `theme-contract.test.ts` checks those pairs and enforces one root rule per palette file. Theme specific decorations can be added to `theme-decorations.css` when they cannot be expressed as a color or surface token.
