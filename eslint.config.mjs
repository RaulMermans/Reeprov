import js from "@eslint/js";
import coreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

const REACT = ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}", "lib/**/*.tsx", "lib/runs/use*.ts", "lib/visualGraph/viewport.ts"];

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
      // Frozen for a published experiment: a test compares them with the commit it was run from.
      "research/swarmguard-testbed/src/karmaPolice/**",
      "research/swarmguard-testbed/src/baselines/**",
    ],
  },
  js.configs.recommended,
  // The rules of React and Next.js, where there is React. Elsewhere `use…` is an ordinary name.
  ...coreWebVitals.map((config) => (config.rules ? { ...config, files: REACT } : config)),
  ...nextTypescript,
  {
    files: ["**/*.{ts,tsx,mjs}"],
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", {
        argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_", ignoreRestSiblings: true,
      }],
    },
  },
  {
    // Known remainder, listed in docs/TECHNICAL_DEBT.md (D28). `npm run lint` fails when there is more of it than now.
    files: ["**/*.{ts,tsx}"],
    rules: { "@typescript-eslint/no-explicit-any": "warn" },
  },
  {
    // Advice for the React compiler, which this application does not use. Same remainder, same limit.
    files: REACT,
    rules: {
      "react-hooks/immutability": "warn", "react-hooks/refs": "warn", "react-hooks/set-state-in-effect": "warn", "react-hooks/static-components": "warn",
    },
  },
  {
    // Tests build broken input on purpose, which the types would refuse.
    files: ["**/__tests__/**", "tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // Example agents and the CI client are standalone Node programs.
    files: ["examples/**/*.mjs", "integrations/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly", structuredClone: "readonly", fetch: "readonly", URL: "readonly", AbortSignal: "readonly" },
    },
  },
];

export default eslintConfig;
