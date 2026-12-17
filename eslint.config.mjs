// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import security from 'eslint-plugin-security';
import globals from 'globals';

/** Bans that apply everywhere (security-baseline SEC-AP; execution-plan S0.5). */
const bannedSyntax = [
  { selector: "CallExpression[callee.name='eval']", message: 'eval is not allowed.' },
  { selector: "NewExpression[callee.name='Function']", message: 'new Function is not allowed.' },
  {
    selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
    message: 'dangerouslySetInnerHTML is not allowed.',
  },
  {
    selector: "Property[key.name='rejectUnauthorized'][value.value=false]",
    message: 'TLS certificate checks are never turned off (SEC-CR-1).',
  },
  {
    selector: "Literal[value='NODE_TLS_REJECT_UNAUTHORIZED']",
    message: 'TLS certificate checks are never turned off (SEC-CR-1).',
  },
  {
    selector: 'MemberExpression[property.name=/^\\$(queryRawUnsafe|executeRawUnsafe)$/]',
    message: 'Use $queryRaw / $executeRaw with tagged templates (bound parameters).',
  },
];

/** Money rules: no JS number arithmetic on money (system-design §3.3). Use Money / decimal.js. */
const moneySyntax = [
  ...bannedSyntax,
  {
    selector: "CallExpression[callee.name='parseFloat']",
    message: 'Use Money/decimal.js, not parseFloat.',
  },
  {
    selector: "CallExpression[callee.property.name='toFixed']",
    message: 'Use Money.toString() (exact decimal), not Number.toFixed.',
  },
];

/** Package boundaries (system-design §2, dependency rules). */
const boundary = (/** @type {string[]} */ allowedEirs) => ({
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        { group: ['**/apps/*', '../../apps/**'], message: 'Packages never import from apps.' },
        {
          regex: `^@eirs/(?!(${allowedEirs.join('|') || '__none__'})(/|$))`,
          message: 'This workspace may not import that @eirs package (system-design §2).',
        },
      ],
    },
  ],
});

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/generated/**',
      'research_notes/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  security.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      'no-restricted-syntax': ['error', ...bannedSyntax],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      // Object lookups by known keys are flagged too often to be useful; reviews cover the rest.
      'security/detect-object-injection': 'off',
    },
  },
  {
    files: [
      '*.config.ts',
      '*.config.mjs',
      '**/*.config.ts',
      '**/*.config.mjs',
      'eslint.config.mjs',
      'deploy/**/*.mjs',
    ],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['packages/shared/src/**', 'packages/tax-engine/src/**', 'packages/documents/src/**'],
    rules: { 'no-restricted-syntax': ['error', ...moneySyntax] },
  },
  { files: ['packages/shared/src/**'], rules: boundary([]) },
  { files: ['packages/tax-engine/src/**'], rules: boundary(['shared']) },
  { files: ['packages/crypto/src/**'], rules: boundary(['shared']) },
  { files: ['packages/documents/src/**'], rules: boundary(['shared', 'tax-engine']) },
  { files: ['packages/db/src/**'], rules: boundary(['shared', 'crypto']) },
  { files: ['packages/bir-adapter/src/**'], rules: boundary(['shared', 'crypto']) },
  // The adapter's tests run against the fake BIR server; its own code never imports it.
  {
    files: ['packages/bir-adapter/src/**/*.test.ts'],
    rules: boundary(['shared', 'crypto', 'fake-bir']),
  },
  { files: ['apps/web/src/**'], rules: boundary(['shared', 'tax-engine']) },
  {
    files: ['apps/web/src/**'],
    languageOptions: { globals: { ...globals.browser } },
    // react-hook-form's handleSubmit(async …) in onSubmit handles its own promise.
    rules: {
      '@typescript-eslint/no-misused-promises': [
        'error',
        { checksVoidReturn: { attributes: false } },
      ],
    },
  },
  { files: ['apps/fake-bir/src/**'], rules: boundary(['shared']) },
  {
    files: ['**/*.test.ts', '**/*.db.test.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
);
