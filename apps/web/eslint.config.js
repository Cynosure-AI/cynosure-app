import pluginVue from 'eslint-plugin-vue'
import vueTsEslintConfig from '@vue/eslint-config-typescript'

const FIXED_COLOR = String.raw`/(^|[\s:])[a-z-]+-(red|rose|pink|fuchsia|purple|violet|indigo|blue|sky|cyan|teal|emerald|green|lime|yellow|amber|orange|gray|slate|zinc|neutral|stone)-\d{2,3}\b/`
const FIXED_COLOR_MESSAGE = 'This color is the same in every theme. Use a status-*, hue-*, accent-*, ink-* or theme-* color, see THEMING.md.'
const SMALL_TEXT = String.raw`/(^|[\s:])text-\[(\d|10)(\.\d+)?px\]/`
const SMALL_TEXT_MESSAGE = 'Too small to read. Use text-xs, or text-[11px] for badges, counters and key caps.'

export default [
  {
    ignores: ['dist/**', '**/*.js', '**/*.mjs', '**/*.cjs'],
  },
  ...pluginVue.configs['flat/recommended'],
  ...vueTsEslintConfig(),
  {
    rules: {
      'vue/multi-word-component-names': 'off',
      // A missing import renders an unknown tag, and the type check does not notice.
      'vue/no-undef-components': ['error', { ignorePatterns: ['RouterLink', 'RouterView'] }],
      // Use askConfirm: browser pop-ups look foreign, and Electron has no prompt().
      'no-alert': 'error',
      'vue/no-restricted-syntax': ['error',
        ...['VLiteral[value=%]', 'VElement Literal[value=%]', 'VElement TemplateElement[value.raw=%]'].flatMap(selector => [
          {
            selector: selector.replace('%', String.raw`/(^|[\s:])-?z-([[(]|\d\d|[2-9])/`),
            message: 'Use the named layers from main.css (z-sticky, z-dialog, …), or z-0, z-1 and -z-1 within a component.',
          },
          { selector: selector.replace('%', FIXED_COLOR), message: FIXED_COLOR_MESSAGE },
          { selector: selector.replace('%', SMALL_TEXT), message: SMALL_TEXT_MESSAGE },
        ])],
      // The same for class names kept in scripts.
      'no-restricted-syntax': ['error', ...['Literal[value=%]', 'TemplateElement[value.raw=%]'].flatMap(selector => [
        { selector: selector.replace('%', FIXED_COLOR), message: FIXED_COLOR_MESSAGE },
        { selector: selector.replace('%', SMALL_TEXT), message: SMALL_TEXT_MESSAGE },
      ])],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Pictures of paper documents, which look the same in every theme.
    files: ['src/components/shared/DocumentTypeArt.{vue,test.ts}', 'src/utils/document-types.ts'],
    rules: { 'vue/no-restricted-syntax': 'off', 'no-restricted-syntax': 'off' },
  },
]
