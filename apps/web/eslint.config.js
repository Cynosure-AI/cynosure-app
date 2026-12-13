import pluginVue from 'eslint-plugin-vue'
import vueTsEslintConfig from '@vue/eslint-config-typescript'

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
      'vue/no-restricted-syntax': ['error', ...['VLiteral[value=%]', 'VElement Literal[value=%]', 'VElement TemplateElement[value.raw=%]'].map(selector => ({
        selector: selector.replace('%', String.raw`/(^|[\s:])-?z-([[(]|\d\d|[2-9])/`),
        message: 'Use the named layers from main.css (z-sticky, z-dialog, …), or z-0, z-1 and -z-1 within a component.',
      }))],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
]
