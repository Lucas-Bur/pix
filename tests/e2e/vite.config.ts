import "vite-plus/test/config"
import { defineConfig } from "vite-plus"

// These tests need the built CLI, the models, and a llama-server, so `vp test` leaves them out.
export default defineConfig({
  resolve: { dedupe: ["vitest"] },
  test: {
    server: { deps: { inline: ["@effect/vitest"] } },
    include: ["tests/e2e/**/*.e2e.ts"],
    // The first run downloads about 220 MB.
    testTimeout: 600_000,
  },
})
