import "vite-plus/test/config"
import { defineConfig } from "vite-plus"

export default defineConfig({
  resolve: { dedupe: ["vitest"] },
  pack: {
    entry: ["src/index.ts"],
    format: ["esm"],
    dts: false,
    minify: true,
    banner: { js: "#!/usr/bin/env node" },
    deps: {
      neverBundle: [
        "@huggingface/transformers",
        "@sqliteai/sqlite-vector",
        "tree-sitter",
        "tree-sitter-python",
        "tree-sitter-rust",
        "tree-sitter-typescript",
      ],
      onlyBundle: [
        "effect",
        "@effect/ai-openai-compat",
        "@effect/platform-node-shared",
        "@effect/platform-node",
        "@effect/sql-sqlite-node",
        "@clack/core",
        "@clack/prompts",
        "fast-string-truncated-width",
        "fast-string-width",
        "fast-wrap-ansi",
        "ignore",
        "sisteransi",
      ],
    },
  },
  test: {
    server: { deps: { inline: ["@effect/vitest"] } },
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "lcov"],
      include: ["src/**/*.ts"],
    },
  },
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    semi: false,
    singleQuote: false,
    jsdoc: true,
    sortImports: true,
    sortPackageJson: true,
    useTabs: false,
    trailingComma: "all",
    ignorePatterns: ["CHANGELOG.md", ".release-please-manifest.json", ".agents/skills/**"],
  },
  staged: {
    "*.{ts,tsx,js,jsx}": "vp check --fix",
  },
})
