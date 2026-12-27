import { expect, it } from "@effect/vitest"
import type { FileTree } from "@lucas-bur/effect-memfs"
import { Effect, Layer, Result } from "effect"
import { FileSystem } from "effect/FileSystem"

const expectLeft = <A>(result: Result.Result<unknown, A>): A => {
  expect(Result.isFailure(result)).toBe(true)
  if (Result.isSuccess(result)) throw new Error("Expected Failure")
  return result.failure
}
import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { DEFAULT_CONFIG, llamaEmbedder } from "../domain/config.js"
import { DEFAULT_RERANKER, LLAMA_EMBEDDING_PRESETS } from "../domain/llama-models.js"
import { ConfigStore } from "../domain/ports.js"
import { ConfigStoreLive } from "./config-store.js"

const makeLayer = (contents?: FileTree) =>
  Layer.provideMerge(ConfigStoreLive, memoryFsLayer(contents ?? {}))

it.effect("ConfigStore.writeConfig creates .pix config and self-ignore files", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const fs = yield* FileSystem
    yield* store.writeConfig(DEFAULT_CONFIG)
    expect(yield* fs.readFileString(".pix/.gitignore")).toBe("*\n")
    const config = yield* store.readConfig
    expect(config.embedder.model).toBe("f2llm-v2-80m")
    expect(config.chunkTokens).toBeUndefined()
    expect(config.overlapLines).toBe(10)
    expect(config.skipExtensions).toEqual([])
    expect(config.embedder.batchSize).toBe(4)
    expect(config.sparseEmbedder.batchSize).toBe(8)
    expect(config.sparseEmbedder.device).toBe("auto")
    expect(config.ignoredPaths).toEqual([
      ".pix",
      "node_modules",
      ".git",
      "dist",
      "build",
      ".next",
      ".vscode",
      "coverage",
      "*-lock.yaml",
      "*-lock.json",
      "*.lock",
      ".vite-hooks",
      ".fallow",
    ])
  }).pipe(Effect.provide(makeLayer())),
)

it.effect("ConfigStore.readConfig reports a missing project config", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const result = expectLeft(yield* Effect.result(store.readConfig))
    expect(result._tag).toBe("ConfigNotFoundError")
    expect(result.message).toBe(
      "Config file not found. Run pix index for defaults or pix config to choose settings.",
    )
  }).pipe(Effect.provide(makeLayer())),
)

it.effect("ConfigStore.configExists returns false when no config", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const exists = yield* store.configExists
    expect(exists).toBe(false)
  }).pipe(Effect.provide(makeLayer())),
)

it.effect("ConfigStore.configExists returns true when config exists", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    yield* store.writeConfig(DEFAULT_CONFIG)
    const exists = yield* store.configExists
    expect(exists).toBe(true)
  }).pipe(Effect.provide(makeLayer())),
)

it.effect("readConfig returns ConfigMalformedError for invalid JSON", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const result = expectLeft(yield* Effect.result(store.readConfig))
    expect(result._tag).toBe("ConfigMalformedError")
  }).pipe(Effect.provide(makeLayer({ ".pix/config.json": "not json" }))),
)

it.effect("readConfig fills a missing embedder with defaults", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const config = yield* store.readConfig
    expect(config.embedder.model).toBe("f2llm-v2-80m")
    expect(config.chunkTokens).toBe(2000)
  }).pipe(Effect.provide(makeLayer({ ".pix/config.json": JSON.stringify({ chunkTokens: 2000 }) }))),
)

const invalidConfig = {
  ...DEFAULT_CONFIG,
  embedder: { ...DEFAULT_CONFIG.embedder, device: "cuda!" },
}

it.effect("readConfig returns ConfigValidationError for an invalid secret pattern", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip((yield* ConfigStore).readConfig)
    expect(error._tag).toBe("ConfigValidationError")
  }).pipe(
    Effect.provide(
      makeLayer({
        ".pix/config.json": JSON.stringify({ ...DEFAULT_CONFIG, secretPatterns: ["("] }),
      }),
    ),
  ),
)

it.effect("readConfig reads path weights and fills them when missing", () =>
  Effect.gen(function* () {
    const read = (config: string) =>
      Effect.gen(function* () {
        return (yield* (yield* ConfigStore).readConfig).pathWeights
      }).pipe(Effect.provide(makeLayer({ ".pix/config.json": config })))
    expect(yield* read("{}")).toEqual(DEFAULT_CONFIG.pathWeights)
    const pathWeights = [{ paths: ["docs/"], weight: 0.5 }]
    expect(yield* read(JSON.stringify({ pathWeights }))).toEqual(pathWeights)
  }),
)

it.effect.each([0, -1, 1.5])("readConfig rejects the path weight %d", (weight) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip((yield* ConfigStore).readConfig)
    expect(error._tag).toBe("ConfigValidationError")
    expect(error.message).toContain("pathWeights")
  }).pipe(
    Effect.provide(
      makeLayer({
        ".pix/config.json": JSON.stringify({ pathWeights: [{ paths: ["docs/"], weight }] }),
      }),
    ),
  ),
)

it.effect("readConfig returns ConfigValidationError for invalid enum value", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const result = expectLeft(yield* Effect.result(store.readConfig))
    expect(result._tag).toBe("ConfigValidationError")
    expect(result.message).toContain("device")
  }).pipe(
    Effect.provide(
      // Intentionally invalid: device "cuda!" is not in the enum — tests ConfigValidationError path
      makeLayer({ ".pix/config.json": JSON.stringify(invalidConfig) }),
    ),
  ),
)

it.effect("readConfig rejects a non-positive sparse batch size", () =>
  Effect.gen(function* () {
    const result = expectLeft(yield* Effect.result((yield* ConfigStore).readConfig))
    expect(result._tag).toBe("ConfigValidationError")
    expect(result.message).toContain("Invalid .pix/config.json. sparseEmbedder.batchSize: ")
  }).pipe(
    Effect.provide(
      makeLayer({
        ".pix/config.json": JSON.stringify({
          ...DEFAULT_CONFIG,
          sparseEmbedder: { ...DEFAULT_CONFIG.sparseEmbedder, batchSize: 0 },
        }),
      }),
    ),
  ),
)

it.effect("readConfig passes through a valid config", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const config = yield* store.readConfig
    expect(config.embedder.model).toBe("f2llm-v2-80m")
  }).pipe(Effect.provide(makeLayer({ ".pix/config.json": makeConfigJson() }))),
)

it.effect("readConfig fills missing embedder fields with defaults", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const config = yield* store.readConfig
    expect(config.embedder.model).toBe("f2llm-v2-80m")
    expect(config.embedder.device).toBe("auto")
    expect(config.embedder.batchSize).toBe(4)
  }).pipe(
    Effect.provide(
      makeLayer({ ".pix/config.json": JSON.stringify({ chunkTokens: 60, overlapLines: 10 }) }),
    ),
  ),
)

it.effect("readConfig takes missing server settings from the preset of the model", () =>
  Effect.gen(function* () {
    const { embedder } = yield* (yield* ConfigStore).readConfig
    expect(embedder.llamaServer).toMatchObject({ dimensions: 384, url: "http://127.0.0.1:8137" })
    expect(embedder.llamaServer.queryPrefix).toBeUndefined()
  }).pipe(
    Effect.provide(
      makeLayer({
        ".pix/config.json": JSON.stringify({
          embedder: { model: "bekko-a25m", llamaServer: { url: "http://127.0.0.1:8137" } },
        }),
      }),
    ),
  ),
)

it.effect("readConfig rejects another model without its server settings", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip((yield* ConfigStore).readConfig)
    expect(error._tag).toBe("ConfigValidationError")
    expect(error.message).toContain(
      'embedder.model: Unknown GGUF preset "other". Available presets: f2llm-v2-80m',
    )
  }).pipe(
    Effect.provide(
      makeLayer({ ".pix/config.json": JSON.stringify({ embedder: { model: "other" } }) }),
    ),
  ),
)

it.effect("readConfig still fails on bad type", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const result = expectLeft(yield* Effect.result(store.readConfig))
    expect(result._tag).toBe("ConfigValidationError")
  }).pipe(
    Effect.provide(makeLayer({ ".pix/config.json": JSON.stringify({ chunkTokens: "sixty" }) })),
  ),
)

it.effect("ConfigStore.readConfig uses the main checkout in a new worktree", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    expect((yield* store.readConfig).overlapLines).toBe(3)
    yield* store.writeConfig(DEFAULT_CONFIG)
    expect((yield* store.readConfig).overlapLines).toBe(10)
  }).pipe(
    Effect.provide(
      makeLayer({
        ".git": `gitdir: ${process.cwd()}/main/.git/worktrees/w\n`,
        "main/.git/worktrees/w/commondir": "../..\n",
        "main/.pix/config.json": makeConfigJson({ overlapLines: 3 }),
      }),
    ),
  ),
)

it.effect("readConfig rejects unknown settings on every level and lists the valid names", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip((yield* ConfigStore).readConfig)
    expect(error._tag).toBe("ConfigValidationError")
    expect(error.message).toContain("ignorePaths: Unknown setting. Valid names: chunkTokens, ")
    expect(error.message).toContain(
      "sparseEmbedder.batchsize: Unknown setting. Valid names: device, batchSize; ",
    )
    for (const path of ["embedder.llamaServer.uri", "reranker.enable", "pathWeights.0.path"])
      expect(error.message).toContain(`${path}: Unknown setting`)
    expect(error.message).toContain("overlapLines: Expected number")
  }).pipe(
    Effect.provide(
      makeLayer({
        ".pix/config.json": JSON.stringify({
          ignorePaths: ["docs/"],
          overlapLines: "ten",
          embedder: { llamaServer: { uri: "http://127.0.0.1:8080" } },
          sparseEmbedder: { batchsize: 8 },
          reranker: { url: "http://127.0.0.1:8091", candidates: 20, enable: true },
          pathWeights: [{ path: ["docs/"], paths: [], weight: 0.5 }],
        }),
      }),
    ),
  ),
)

it.effect("readConfig names a misspelled server of a model without a preset", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip((yield* ConfigStore).readConfig)
    expect(error.message).toContain("embedder.lamaServer: Unknown setting")
  }).pipe(
    Effect.provide(
      makeLayer({
        ".pix/config.json": JSON.stringify({ embedder: { model: "other", lamaServer: {} } }),
      }),
    ),
  ),
)

it.effect.each([...LLAMA_EMBEDDING_PRESETS])(
  "reads what writeConfig wrote for %s",
  ([model, server]) =>
    Effect.gen(function* () {
      const store = yield* ConfigStore
      const config = {
        ...DEFAULT_CONFIG,
        chunkTokens: 100,
        embedder: llamaEmbedder(model, { ...server, managed: false }),
        reranker: { ...DEFAULT_RERANKER, enabled: true, managed: true },
        pathWeights: [{ paths: ["docs/"], weight: 0.5 }],
      }
      yield* store.writeConfig(config)
      expect(yield* store.readConfig).toEqual(config)
    }).pipe(Effect.provide(makeLayer())),
)
