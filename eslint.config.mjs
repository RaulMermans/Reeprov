import js from "@eslint/js";

const eslintConfig = [
  {
    ignores: [
      ".claude/**",
      ".cursor/**",
      ".next/**",
      "node_modules/**",
      "packages/**/dist/**",
      "dist/**",
      "s12-evidence/**",
      "s13-evidence/**",
      "test-artifacts/**",
      "next-env.d.ts",
      "**/*.ts",
      "**/*.tsx",
    ],
  },
  js.configs.recommended,
  {
    // Example agents and the CI client are standalone Node programs.
    files: ["examples/**/*.mjs", "integrations/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", structuredClone: "readonly", fetch: "readonly", URL: "readonly", AbortSignal: "readonly" },
    },
  },
];

export default eslintConfig;
