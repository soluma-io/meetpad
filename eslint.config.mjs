import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

// Hard-coded UI text is a lint error on every screen (I18N-002). eslint.i18n.config.mjs imports these
// two rule sets for `eslint -c` runs on any .tsx file, so there is one copy.
const UI_ATTR = "/^(aria-label|placeholder|title|alt|label|description|hint|heading|emptyText)$/";

export const i18nRules = {
  "react/jsx-no-literals": [
    "error",
    {
      noStrings: false,
      ignoreProps: true,
      allowedStrings: ["·", "—", "–", "…", "(", ")", ":", "•", "×", "→", "←", "%", "+", "-", "|", "@", "⋮"],
    },
  ],
  "no-restricted-syntax": [
    "error",
    { selector: `JSXAttribute[name.name=${UI_ATTR}] > Literal`, message: "Translate this text with next-intl (docs/04-development/i18n.md)." },
    { selector: `JSXAttribute[name.name=${UI_ATTR}] > JSXExpressionContainer > Literal[value=/[A-Za-z]{2}/]`, message: "Translate this text with next-intl." },
    { selector: `JSXAttribute[name.name=${UI_ATTR}] > JSXExpressionContainer > TemplateLiteral`, message: "Translate this text with next-intl (ICU arguments, not template literals)." },
    { selector: "JSXElement > JSXExpressionContainer > Literal[value=/[A-Za-z]{2}/]", message: "Translate this text with next-intl." },
    { selector: "Property[key.name=/^(label|title|description|placeholder|emptyText|heading|text)$/] > Literal[value=/[A-Za-z]{2}/]", message: "Translate option and item labels with next-intl." },
    { selector: "CallExpression[callee.object.name='toast'] > Literal", message: "Translate toast text with next-intl." },
  ],
};

export const publicPageRules = {
  "no-restricted-imports": [
    "error",
    { paths: [{ name: "next-intl", importNames: ["useFormatter"], message: "Public pages format dates with Intl and the booker's zone (lib/format.ts)." }] },
  ],
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  {
    rules: {
      // `_`-prefixed names are deliberately unused (e.g. omitting fields via destructuring).
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
  // lib/email: the mail templates are read in the reader's language, like every screen.
  { files: ["app/**/*.tsx", "components/**/*.tsx", "features/**/*.tsx", "lib/email/**/*.tsx"], ignores: ["**/*.test.tsx"], rules: i18nRules },
  { files: ["features/bookings/components/**/*.tsx", "app/(site)/**/*.tsx"], ignores: ["**/*.test.tsx"], rules: publicPageRules },
  {
    files: ["tests/e2e/**/*.spec.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [{ name: "@playwright/test", message: "Import from ./fixtures: each test gets its own client address (tests/e2e/fixtures.ts)." }] },
      ],
    },
  },
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Build and test output
    "dist/**",
    "coverage/**",
    "test-results/**",
    "playwright-report/**",
    // Local agent worktrees (untracked)
    ".claude/**",
  ]),
]);

export default eslintConfig;
