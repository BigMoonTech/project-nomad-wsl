import { configApp, RULES_LIST } from '@adonisjs/eslint-config'
import pluginQuery from '@tanstack/eslint-plugin-query'

export default configApp(
  ...pluginQuery.configs['flat/recommended'],
  // The Adonis preset includes .ts only; the React pages need the same checks.
  { files: ['inertia/**/*.tsx'], rules: RULES_LIST },
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      // `value == null` intentionally handles both null and undefined.
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  {
    files: ['inertia/**/*.{ts,tsx}'],
    rules: {
      // Keep React components/contexts and useHook filenames idiomatic without
      // renaming imports across case-sensitive Linux and Windows filesystems.
      '@unicorn/filename-case': [
        'error',
        { cases: { camelCase: true, pascalCase: true, kebabCase: true, snakeCase: true } },
      ],
    },
  }
)
