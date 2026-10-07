import js from "@eslint/js";
import globals from "globals";
import html from "eslint-plugin-html";

const rules = {
  ...js.configs.recommended.rules,
  "no-unused-vars": ["error", { args: "all", caughtErrors: "none" }],
  curly: ["error", "all"],
  eqeqeq: ["error", "always"],
  semi: ["error", "always"],
  quotes: ["error", "double", { avoidEscape: true }],
  indent: ["error", 2, { SwitchCase: 1 }],
  "max-len": ["error", { code: 100, tabWidth: 2 }],
  "no-trailing-spaces": "error",
  "eol-last": ["error", "always"]
};

export default [
  { ignores: ["build/**"] },
  {
    files: ["src/pkjs/**/*.js"],
    languageOptions: {
      ecmaVersion: 5,
      sourceType: "script",
      globals: {
        Pebble: "readonly",
        require: "readonly",
        console: "readonly",
        localStorage: "readonly",
        navigator: "readonly",
        XMLHttpRequest: "readonly"
      }
    },
    rules: { ...rules, strict: ["error", "global"] }
  },
  {
    files: ["src/web/**/*.html"],
    plugins: { html },
    languageOptions: {
      ecmaVersion: 5,
      sourceType: "script",
      globals: { location: "readonly" }
    },
    settings: { "html/indent": "+2" },
    rules: { ...rules, strict: ["error", "function"] }
  },
  {
    files: ["tests/**/*.js", "eslint.config.mjs"],
    languageOptions: { ecmaVersion: 2022, globals: globals.node },
    rules
  },
  {
    files: ["tests/**/*.js"],
    languageOptions: { sourceType: "commonjs" }
  }
];
