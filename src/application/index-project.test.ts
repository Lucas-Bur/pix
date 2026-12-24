import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect, Exit, Layer, Option, Ref } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"
import { vi } from "vitest"

import { makeFailingIndexStore } from "../../tests/test-utils/command.js"
import {
  makeConfigJson,
  TEST_CONFIG_JSON,
  TEST_INDEX_CONTRACT,
} from "../../tests/test-utils/fixtures.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import {
  defaultEmbedderLayer,
  defaultSparseEmbedderLayer,
  testLayer,
} from "../../tests/test-utils/testLayer.js"
import type { Config } from "../domain/config.js"
import type { ChannelDevice } from "../domain/device.js"
import { StoreError } from "../domain/errors.js"
import type { IndexContract } from "../domain/index-data.js"
import type { ParserName } from "../domain/parsers.js"
import { ConfigStore, Embedder, IndexStore, ParserStore, SparseEmbedder } from "../domain/ports.js"
import { SPARSE_CONTRACT } from "../domain/sparse.js"
import { ScannerLive } from "../services/scanner.js"
import { SqliteIndexStoreBase } from "../services/sqlite-index-store.js"
import { IndexProject } from "./index-project.js"
import { QueryProject } from "./query-project.js"

const makeConfig = (overrides: Partial<Config> = {}): string => makeConfigJson(overrides)

const sourceFile = `import { Context, Effect } from "effect"
// Line 2 - ${"padding ".repeat(50)}
export interface AppConfig { name: string; version: string }
// Line 5 - ${"padding ".repeat(50)}
export const DEFAULT_NAME = "pix-app"
// Line 8 - ${"padding ".repeat(50)}
export const createConfig = (name: string) => ({ name, version: "1.0.0" })
// Line 11 - ${"padding ".repeat(50)}
export class Service extends Context.Service<Service>()("Service", {
  accessors: true,
  effect: Effect.gen(function* () { return {} }),
}) {}
// Line 17 - ${"padding ".repeat(50)}
export const isValid = (v: number) => v > 0 && v < 100
// Line 20 - ${"padding ".repeat(50)}
export const transform = (data: readonly string[]) => data.map((s) => s.trim())
// Line 23 - ${"padding ".repeat(50)}
export const DEFAULT_TIMEOUT = 5000
// Line 26 - ${"padding ".repeat(50)}
export const MAX_RETRIES = 3
// Line 29 - ${"padding ".repeat(50)}
export const BATCH_SIZE = 16
// Line 32 - ${"padding ".repeat(50)}
export const OVERLAP_VALUE = 10
// Line 35 - ${"padding ".repeat(50)}
export const MIN_CHUNK = 20
// Line 38 - ${"padding ".repeat(50)}
export const readConfig = async () => ({ name: "test" })
// Line 41 - ${"padding ".repeat(50)}
export const writeConfig = async (cfg: AppConfig) => { void cfg }
// Line 44 - ${"padding ".repeat(50)}
export const parseArgs = (argv: readonly string[]) => argv.slice(2)
// Line 47 - ${"padding ".repeat(50)}
export const formatOutput = (data: unknown) => JSON.stringify(data)
// Line 50 - ${"padding ".repeat(50)}
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// Line 53 - ${"padding ".repeat(50)}
export const randomId = () => Math.random().toString(36).slice(2, 10)
// Line 56 - ${"padding ".repeat(50)}
export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
// Line 59 - ${"padding ".repeat(50)}
export const sum = (arr: readonly number[]) => arr.reduce((a, b) => a + b, 0)
// Line 62 - ${"padding ".repeat(50)}
export const average = (arr: readonly number[]) => sum(arr) / arr.length
// Line 65 - ${"padding ".repeat(50)}
`

const sources = {
  "src/a.ts": sourceFile,
  "src/b.ts": sourceFile,
}
const fixtures = { ".pix/config.json": makeConfig(), ...sources }

/** Sparse embedder that, like the live adapter, only knows its device after the first batch. */
const lazySparseEmbedder = (device: ChannelDevice) =>
  Layer.effect(
    SparseEmbedder,
    Effect.gen(function* () {
      const active = yield* Ref.make<ChannelDevice | undefined>(undefined)
      const limits = {
        model: SPARSE_CONTRACT.model,
        maxInputTokens: 512,
      }
      return {
        contract: SPARSE_CONTRACT,
        limits,
        countTokens: () => Effect.succeed(0),
        batch: (texts: readonly string[]) =>
          Effect.as(
            Ref.set(active, device),
            texts.map(() => ({ terms: [] })),
          ),
        getDevice: Ref.get(active),
        loadIdf: Effect.succeed([]),
        tokenizeQuery: () => Effect.succeed({ tokenIds: [], contract: SPARSE_CONTRACT }),
      }
    }),
  )

it.effect("IndexProject.index scans, chunks, embeds, and stores", () =>
  Effect.gen(function* () {
    const result = yield* (yield* IndexProject).index()
    expect(result.success).toBe(true)
    expect(result.status.chunks).toBeGreaterThan(0)
    expect(result.status.files).toBe(2)
    expect(result.status.totalLines).toBeGreaterThan(0)
  }).pipe(
    Effect.provide(testLayer({ contents: fixtures, scannerLayer: ScannerLive })),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index performs no embedding or commit when all files are unchanged", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const first = yield* index.index()
    const second = yield* index.index()

    expect(first.processedFiles).toBe(2)
    expect(first.refresh).toBe("full")
    // One chunk text for both files, and one start for each file.
    expect(first.cacheMisses).toBe(3)
    expect(second.reusedFiles).toBe(2)
    expect(second.refresh).toBe("none")
    expect(second.processedFiles).toBe(0)
    expect(second.cacheHits).toBe(0)
    expect(second.cacheMisses).toBe(0)
  }).pipe(
    Effect.provide(testLayer({ contents: fixtures, scannerLayer: ScannerLive })),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index keeps each channel within its own batch limit", () => {
  const sizes = { dense: [] as number[], sparse: [] as number[] }
  const embedderLayer = Layer.effect(
    Embedder,
    Effect.map(Embedder, (embedder) => ({
      ...embedder,
      batch: (texts: readonly string[]) => {
        sizes.dense.push(texts.length)
        return embedder.batch(texts)
      },
    })),
  ).pipe(Layer.provide(defaultEmbedderLayer))
  const sparseEmbedderLayer = Layer.effect(
    SparseEmbedder,
    Effect.map(SparseEmbedder, (embedder) => ({
      ...embedder,
      batch: (texts: readonly string[]) => {
        sizes.sparse.push(texts.length)
        return embedder.batch(texts)
      },
    })),
  ).pipe(Layer.provide(lazySparseEmbedder({ device: "cpu", fallbacks: [] })))
  return Effect.gen(function* () {
    const { cacheMisses } = yield* (yield* IndexProject).index()
    // Dense embeds a chunk and the start of each file, Sparse only the chunks.
    expect(cacheMisses).toBe(10)
    expect(sizes).toEqual({ dense: [2, 2, 2, 2, 2], sparse: [4, 1] })
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfigJson({
            embedder: { batchSize: 2 },
            sparseEmbedder: { batchSize: 4 },
          }),
          ...Object.fromEntries(
            [1, 2, 3, 4, 5].map((id) => [`src/${id}.ts`, `export const value${id} = ${id}\n`]),
          ),
        },
        scannerLayer: ScannerLive,
        embedderLayer,
        sparseEmbedderLayer,
      }),
    ),
    Effect.scoped,
  )
})

it.effect(
  "IndexProject.index leaves files with secrets out and reads them again after a change",
  () => {
    const { ref, layer: displayLayer } = silentDisplay()
    const key = `AKIA${"A".repeat(16)}`
    return Effect.gen(function* () {
      const index = yield* IndexProject
      const fs = yield* FileSystem
      const first = yield* index.index()
      expect(first.diagnostics).toEqual([
        {
          kind: "skipped-secret",
          file: "src/secret.ts",
          message: "The file contains a possible secret",
          startLine: 2,
        },
      ])
      expect(yield* Ref.get(ref)).toContainEqual(
        expect.objectContaining({
          severity: "warn",
          message: "Skipped src/secret.ts: possible secret on line 2",
        }),
      )
      const { entries } = yield* (yield* IndexStore).loadSearchData
      expect(new Set(entries.map(({ file }) => file))).toEqual(new Set(["src/a.ts"]))
      expect((yield* index.index()).refresh).toBe("none")

      yield* fs.writeFileString("src/secret.ts", "export const region = 'eu-central-1'\n")
      const cleaned = yield* index.index()
      expect(cleaned.diagnostics).toEqual([])
      expect((yield* (yield* IndexStore).loadSearchData).entries.map(({ file }) => file)).toContain(
        "src/secret.ts",
      )
    }).pipe(
      Effect.provide(
        testLayer({
          contents: {
            ".pix/config.json": makeConfigJson(),
            "src/a.ts": sourceFile,
            "src/secret.ts": `export const region = 'eu-central-1'\nconst key = "${key}"\n`,
          },
          scannerLayer: ScannerLive,
          displayLayer,
        }),
      ),
      Effect.scoped,
    )
  },
)

it.effect("IndexProject.index with onlyPaths refreshes matching files and keeps the others", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const fs = yield* FileSystem
    const store = yield* IndexStore
    const files = Effect.map(store.loadSearchData, ({ entries }) =>
      [...new Set(entries.map(({ file }) => file))].sort(),
    )
    const onlyPaths = ["*.md"]

    yield* index.index({ onlyPaths })
    expect(yield* files).toEqual(["docs/a.md"])
    expect((yield* index.index({ onlyPaths })).refresh).toBe("none")

    expect((yield* index.index()).reusedFiles).toBe(1)
    expect(yield* files).toEqual(["docs/a.md", "src/a.ts"])

    yield* fs.writeFileString("docs/b.md", "# Another long enough heading")
    yield* fs.writeFileString("src/b.ts", sourceFile)
    expect(yield* index.index({ onlyPaths })).toMatchObject({ processedFiles: 1, reusedFiles: 2 })
    expect(yield* files).toEqual(["docs/a.md", "docs/b.md", "src/a.ts"])

    yield* fs.remove("docs/a.md")
    yield* fs.remove("src/a.ts")
    yield* index.index({ onlyPaths })
    expect(yield* files).toEqual(["docs/b.md", "src/a.ts"])
    yield* index.index()
    expect(yield* files).toEqual(["docs/b.md", "src/b.ts"])
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfigJson(),
          "docs/a.md": "# A heading that is long enough",
          "src/a.ts": sourceFile,
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index leaves files above the size limit out and names them", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const { diagnostics } = yield* index.index()
    expect(diagnostics).toContainEqual({
      kind: "skipped-file",
      file: "src/data.ts",
      message: "15.0 KB exceed the limit of 10.0 KB (maxFileBytes in .pix/config.json)",
    })
    const { entries } = yield* (yield* IndexStore).loadSearchData
    expect(new Set(entries.map(({ file }) => file))).toEqual(new Set(["src/a.ts"]))
    expect((yield* index.index()).refresh).toBe("none")
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfigJson({ maxFileBytes: 10_240 }),
          "src/a.ts": sourceFile,
          "src/data.ts": "x".repeat(15_360),
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index records the devices and warns only when a model ran", () => {
  const { ref, layer: displayLayer } = silentDisplay()
  const fallbacks = [{ device: "cuda", reason: "libcudnn.so.9 not found" }]
  const warnings = Effect.map(Ref.get(ref), (entries) =>
    entries.filter((entry) => entry._tag === "log" && entry.severity === "warn"),
  )
  return Effect.gen(function* () {
    const index = yield* IndexProject
    const first = yield* index.index()
    expect(first.devices).toEqual({ sparse: { device: "cpu", fallbacks } })
    expect(yield* warnings).toEqual([
      expect.objectContaining({
        message: "Sparse fell back to cpu. CUDA: libcudnn.so.9 not found",
      }),
    ])

    const second = yield* index.index()
    expect(second.refresh).toBe("none")
    expect(second.devices).toEqual(first.devices)
    expect((yield* (yield* IndexStore).getStatus).devices).toEqual(first.devices)
    expect(yield* warnings).toHaveLength(1)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: fixtures,
        scannerLayer: ScannerLive,
        displayLayer,
        sparseEmbedderLayer: lazySparseEmbedder({ device: "cpu", fallbacks }),
      }),
    ),
    Effect.scoped,
  )
})

it.effect("IndexProject.index rechunks unchanged files when the token contract changes", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const fs = yield* FileSystem
    yield* index.index()

    yield* fs.writeFileString(".pix/config.json", makeConfig({ chunkTokens: 100 }))
    const result = yield* index.index()

    expect(result.refresh).toBe("full")
    expect(result.reusedFiles).toBe(0)
    expect(result.processedFiles).toBe(2)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfig({ chunkTokens: 200 }),
          ...sources,
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect(
  "IndexProject.index checks files for secrets that another checkout already indexed",
  () => {
    const indexStoreLayer = Layer.effect(
      IndexStore,
      Effect.map(IndexStore, (store) => ({
        ...store,
        // A base index has the content of another checkout, but not its file times.
        loadIndexSnapshot: (contract: IndexContract) =>
          Effect.map(
            store.loadIndexSnapshot(contract),
            Option.map((snapshot) => ({
              ...snapshot,
              files: snapshot.files.map((file) => ({ ...file, mtimeMs: -1 })),
            })),
          ),
      })),
    ).pipe(Layer.provide(SqliteIndexStoreBase))
    return Effect.gen(function* () {
      const index = yield* IndexProject
      const configStore = yield* ConfigStore
      const fs = yield* FileSystem
      yield* index.index()
      const config = yield* configStore.readConfig
      yield* configStore.writeConfig({ ...config, secretPatterns: ["internal-[0-9]+"] })
      yield* fs.remove("src/a.ts")
      const { diagnostics } = yield* index.index()
      expect(diagnostics.map(({ kind, file }) => [kind, file])).toEqual([
        ["skipped-secret", "src/token.ts"],
      ])
      expect((yield* (yield* IndexStore).loadSearchData).entries).toEqual([])
    }).pipe(
      Effect.provide(
        testLayer({
          contents: {
            ".pix/config.json": makeConfigJson(),
            "src/a.ts": sourceFile,
            "src/token.ts": `export const token = "internal-1234"\n`,
          },
          scannerLayer: ScannerLive,
          indexStoreLayer,
        }),
      ),
      Effect.scoped,
    )
  },
)

it.effect(
  "IndexProject rechecks the sparse contract if the snapshot changes after the scan",
  () => {
    const indexStoreLayer = Layer.effect(
      IndexStore,
      Effect.gen(function* () {
        const store = yield* IndexStore
        return {
          ...store,
          // Simulate another writer replacing the index between the freshness check and refresh.
          loadIndexSnapshot: (contract: IndexContract) =>
            store.loadIndexSnapshot(contract).pipe(
              Effect.map(
                Option.map((snapshot) => ({
                  ...snapshot,
                  sparseContract: {
                    ...snapshot.sparseContract,
                    modelRevision: "different-revision",
                  },
                })),
              ),
            ),
        }
      }),
    ).pipe(Layer.provide(SqliteIndexStoreBase))

    return Effect.gen(function* () {
      const index = yield* IndexProject
      yield* index.index()
      yield* (yield* FileSystem).remove("src/b.ts")
      const result = yield* index.index()
      expect(result.refresh).toBe("full")
      expect(result.processedFiles).toBe(1)
      expect(result.reusedFiles).toBe(0)
      expect(result.status.files).toBe(1)
      expect((yield* index.index()).refresh).toBe("none")
    }).pipe(
      Effect.provide(testLayer({ contents: fixtures, scannerLayer: ScannerLive, indexStoreLayer })),
    )
  },
)

it.effect("IndexProject.index handles changed, deleted, and renamed files", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const fs = yield* FileSystem
    yield* index.index()

    yield* fs.writeFileString("src/a.ts", `${sourceFile}\nexport const changed = true`)
    yield* fs.remove("src/b.ts")
    yield* fs.writeFileString("src/renamed.ts", sourceFile)
    const result = yield* index.index()

    expect(result.status.files).toBe(2)
    expect(result.refresh).toBe("incremental")
    expect(result.processedFiles).toBe(2)
    expect(result.cacheHits).toBeGreaterThan(0)
    const query = yield* (yield* QueryProject).queryProject("createConfig", {
      topK: 10,
      noContent: true,
    })
    expect(query.results.some((entry) => entry.file.endsWith("renamed.ts"))).toBe(true)
    expect(query.results.some((entry) => entry.file.endsWith("b.ts"))).toBe(false)
  }).pipe(
    Effect.provide(testLayer({ contents: fixtures, scannerLayer: ScannerLive })),
    Effect.scoped,
  ),
)

/** Embedders that return text-dependent vectors and record what they computed. */
const recordingEmbedders = (failAfter = Number.POSITIVE_INFINITY) => {
  const dense: string[] = []
  const sparse: string[] = []
  const counted: string[] = []
  return {
    dense,
    sparse,
    counted,
    embedderLayer: Layer.effect(
      Embedder,
      Effect.map(Embedder, (base) => ({
        ...base,
        countTokens: (text: string) => Effect.sync(() => counted.push(text)).pipe(Effect.as(1)),
        batch: (texts: readonly string[]) =>
          Effect.suspend(() => {
            if (dense.length + texts.length > failAfter) return Effect.die("interrupted")
            dense.push(...texts)
            return Effect.succeed(
              texts.map((text) => ({
                vector: new Float32Array(320).fill(text.length / 7),
                dims: 320,
              })),
            )
          }),
      })),
    ).pipe(Layer.provide(defaultEmbedderLayer)),
    sparseEmbedderLayer: Layer.effect(
      SparseEmbedder,
      Effect.map(SparseEmbedder, (base) => ({
        ...base,
        batch: (texts: readonly string[]) =>
          Effect.sync(() => {
            sparse.push(...texts)
            return texts.map((text) => ({ terms: [{ tokenId: 5, weight: text.length / 7 }] }))
          }),
      })),
    ).pipe(Layer.provide(defaultSparseEmbedderLayer)),
  }
}

const temporaryCache = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "pix-index-cache-"))),
  (directory) => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
).pipe(Effect.map((directory) => join(directory, "embeddings.db")))

const manyFiles = Object.fromEntries(
  Array.from({ length: 40 }, (_, index) => [
    `src/file${index}.ts`,
    `export const value${index} = ${"1".repeat(index + 1)}\n`,
  ]),
)

it.effect("IndexProject reuses embeddings of another project with the same content", () =>
  Effect.gen(function* () {
    const embeddingCache = yield* temporaryCache
    const indexCopy = (contents: Record<string, string>) => {
      const { dense, sparse, counted, ...layers } = recordingEmbedders()
      return Effect.gen(function* () {
        const result = yield* (yield* IndexProject).index()
        const snapshot = yield* (yield* IndexStore).loadIndexSnapshot(TEST_INDEX_CONTRACT)
        return { result, dense, sparse, counted, entries: Option.getOrThrow(snapshot).entries }
      }).pipe(
        Effect.provide(
          testLayer({
            contents: { ".pix/config.json": makeConfig(), ...contents },
            scannerLayer: ScannerLive,
            embeddingCache,
            ...layers,
          }),
        ),
        Effect.scoped,
      )
    }

    const first = yield* indexCopy(manyFiles)
    expect(first.dense).toHaveLength(80)
    const copy = yield* indexCopy(manyFiles)
    expect(copy.dense).toEqual([])
    expect(copy.sparse).toEqual([])
    expect(copy.counted).toEqual([])
    expect(copy.result.cacheHits).toBe(80)
    expect(copy.entries).toEqual(first.entries)

    const changed = "export const changed = true\n"
    const edited = yield* indexCopy({ ...manyFiles, "src/file3.ts": changed })
    expect(edited.dense).toEqual([changed.trimEnd(), `src/file3.ts\n${changed.trimEnd()}`])
    expect(edited.sparse).toHaveLength(1)
  }).pipe(Effect.scoped),
)

it.effect("IndexProject keeps the embeddings of an interrupted run", () =>
  Effect.gen(function* () {
    const embeddingCache = yield* temporaryCache
    const run = (embedders: ReturnType<typeof recordingEmbedders>) =>
      Effect.gen(function* () {
        return yield* (yield* IndexProject).index()
      }).pipe(
        Effect.provide(
          testLayer({
            contents: { ".pix/config.json": makeConfig(), ...manyFiles },
            scannerLayer: ScannerLive,
            embeddingCache,
            embedderLayer: embedders.embedderLayer,
            sparseEmbedderLayer: embedders.sparseEmbedderLayer,
          }),
        ),
        Effect.scoped,
      )

    const interrupted = recordingEmbedders(20)
    expect(Exit.isFailure(yield* Effect.exit(run(interrupted)))).toBe(true)
    expect(interrupted.dense.length).toBeGreaterThan(0)

    const resumed = recordingEmbedders()
    yield* run(resumed)
    expect(resumed.dense).toHaveLength(80 - interrupted.dense.length)
  }).pipe(Effect.scoped),
)

it.effect("IndexProject reuses embeddings that a later version of the file displaced", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const fs = yield* FileSystem
    yield* index.index()

    yield* fs.writeFileString("src/a.ts", `${sourceFile}\nexport const changed = true`)
    yield* index.index()

    yield* fs.writeFileString("src/a.ts", sourceFile)
    const reverted = yield* index.index()
    expect(reverted.cacheHits).toBeGreaterThan(0)
    expect(reverted.cacheMisses).toBe(0)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": makeConfig(), "src/a.ts": sourceFile },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index propagates errors from IndexStore", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit((yield* IndexProject).index())

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) {
      expect(exit.cause.reasons[0]._tag).toBe("Fail")
      const failReason = exit.cause.reasons[0]
      if (failReason._tag === "Fail") {
        expect(failReason.error).toBeInstanceOf(StoreError)
      }
    }
  }).pipe(
    Effect.provide(
      testLayer({
        contents: fixtures,
        scannerLayer: ScannerLive,
        indexStoreLayer: makeFailingIndexStore("persistIndex"),
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index returns zero status when no files found", () =>
  Effect.gen(function* () {
    const result = yield* (yield* IndexProject).index()
    expect(result.success).toBe(true)
    expect(result.status.chunks).toBe(0)
    expect(result.status.files).toBe(0)
    expect(result.status.totalLines).toBe(0)
    expect(result.status.byteSize).toBe(0)
  }).pipe(Effect.provide(testLayer({})), Effect.scoped),
)

it.effect("IndexProject.index uses custom extensions from config", () =>
  Effect.gen(function* () {
    const result = yield* (yield* IndexProject).index()
    expect(result.success).toBe(true)
    expect(result.status.chunks).toBeGreaterThan(0)
    expect(result.status.files).toBe(1)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfig(),
          "src/script.py": `# Python script\n${"print('line')\n".repeat(70)}`,
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index assigns global chunk indices to identifiers across files", () =>
  Effect.gen(function* () {
    yield* (yield* IndexProject).index()
    const store = yield* IndexStore
    const { identifierIndex, entries } = yield* store.loadSearchData

    expect(entries.length).toBe(2)
    const alphaIdxs = identifierIndex.exact["alpha"]
    const betaIdxs = identifierIndex.exact["beta"]
    expect(alphaIdxs).toBeDefined()
    expect(betaIdxs).toBeDefined()
    expect(alphaIdxs.length).toBe(1)
    expect(betaIdxs.length).toBe(1)
    expect(alphaIdxs[0]).not.toBe(betaIdxs[0])
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": TEST_CONFIG_JSON,
          "src/idx_a.ts": "export function alpha() { return 1 }",
          "src/idx_b.ts": "export function beta() { return 2 }",
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index finds every method of a class that spans several chunks", () => {
  const names = Array.from({ length: 12 }, (_, index) => `method${index}`)
  const classFile = (comment: string) =>
    `${comment}\nclass Large {\n${names.map((name) => `  ${name}() { return "\u00fc" }`).join("\n")}\n}\n`
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const project = yield* IndexProject
    const store = yield* IndexStore
    const expectEveryMethod = Effect.gen(function* () {
      const { identifierIndex, entries } = yield* store.loadSearchData
      const text = yield* fs.readFileString("src/large.ts")
      expect(entries.filter(({ file }) => file === "src/large.ts").length).toBeGreaterThan(2)
      for (const name of names) {
        const indexes = identifierIndex.exact[name]
        expect(indexes).toHaveLength(1)
        const { file, startOffset, endOffset } = entries[indexes[0]!]!
        expect(file).toBe("src/large.ts")
        expect(text.slice(startOffset, endOffset)).toContain(`${name}()`)
      }
    })

    yield* project.index()
    yield* expectEveryMethod
    // The changed file and the reused one are merged, and the new file moves all positions.
    yield* fs.writeFileString("src/a.ts", "export const first = 1")
    yield* project.index()
    yield* expectEveryMethod
    yield* fs.writeFileString("src/large.ts", classFile("// A longer comment \u20ac"))
    yield* project.index()
    yield* expectEveryMethod
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfig({ chunkTokens: 100 }),
          "src/large.ts": classFile("// \u00e4"),
          "src/z.ts": "export const last = 1",
        },
        scannerLayer: ScannerLive,
        embedderLayer: Layer.effect(
          Embedder,
          Effect.map(Embedder, (base) => ({
            ...base,
            countTokens: (text: string) => Effect.succeed(text.length),
          })),
        ).pipe(Layer.provide(defaultEmbedderLayer)),
      }),
    ),
    Effect.scoped,
  )
})

it.effect("IndexProject.index respects chunkConcurrency values", () =>
  Effect.gen(function* () {
    for (const { label, chunkConcurrency } of [
      { label: "missing (default 8)", chunkConcurrency: undefined },
      { label: "explicit 1", chunkConcurrency: 1 },
      { label: "clamped 0 to 1", chunkConcurrency: 0 },
      { label: "high 64", chunkConcurrency: 64 },
    ]) {
      const configObj = chunkConcurrency !== undefined ? { chunkConcurrency } : {}

      const result = yield* Effect.gen(function* () {
        return yield* (yield* IndexProject).index()
      }).pipe(
        Effect.provide(
          testLayer({
            contents: {
              ".pix/config.json": makeConfig(configObj),
              "src/a.ts": sourceFile,
              "src/b.ts": sourceFile,
            },
            scannerLayer: ScannerLive,
          }),
        ),
        Effect.scoped,
      )

      expect(result.success, `chunkConcurrency=${label}`).toBe(true)
      expect(result.status.chunks, `chunkConcurrency=${label}`).toBeGreaterThan(0)
      expect(result.status.files, `chunkConcurrency=${label}`).toBe(2)
    }
  }),
)

it.effect("IndexProject.index auto-initializes when config is missing", () =>
  Effect.gen(function* () {
    const configStore = yield* ConfigStore
    expect(yield* configStore.configExists).toBe(false)

    const result = yield* (yield* IndexProject).index()
    expect(result.success).toBe(true)
    const exists = yield* configStore.configExists
    expect(exists).toBe(true)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { "docs/manual.xyz": "not indexed" },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index skips files with unknown extensions", () =>
  Effect.gen(function* () {
    const result = yield* (yield* IndexProject).index()
    expect(result.success).toBe(true)
    expect(result.status.files).toBe(1)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfig(),
          "src/a.ts": sourceFile,
          "docs/manual.xyz": "some content with unknown extension type here",
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index includes scripts without an extension and reuses them", () =>
  Effect.gen(function* () {
    const project = yield* IndexProject
    const first = yield* project.index()
    expect(first.status.files).toBe(2)
    expect(first.excludedRepositories).toEqual([
      { directory: `${process.cwd()}/repos`, names: ["api"] },
    ])

    const second = yield* project.index()
    expect(second.refresh).toBe("none")
    expect(second.excludedRepositories).toEqual(first.excludedRepositories)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfig(),
          ".gitignore": "repos/\n",
          "repos/api/.git/HEAD": "ref",
          "src/a.ts": sourceFile,
          "bin/query": `#!/usr/bin/env bash\n${"echo line\n".repeat(70)}`,
          "bin/data": "neither a script nor a known file",
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index skips files in skipExtensions", () =>
  Effect.gen(function* () {
    const result = yield* (yield* IndexProject).index()
    expect(result.success).toBe(true)
    expect(result.status.files).toBe(1)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfig({ skipExtensions: [".py"] }),
          "src/a.ts": sourceFile,
          "src/script.py": `# Python script\n${"print('line')\n".repeat(70)}`,
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("a changed import moves the files it names, although they did not change", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const fs = yield* FileSystem
    const query = yield* QueryProject
    /** Scores for a query that finds the imported name only in the importing file. */
    const scores = Effect.gen(function* () {
      const { results } = yield* query.queryProject("shared value or fetchInvoice", {
        onlyPaths: ["src/a.ts", "src/b.ts", "src/new.ts"],
      })
      return new Map(results.map(({ file, score, channels }) => [file, { score, channels }]))
    })
    const expectImported = (imported: string, other: string) =>
      Effect.map(scores, (found) => {
        expect(found.get(imported)!.score).toBeGreaterThan(found.get(other)!.score)
        expect(found.get(imported)!.channels.importNames).toBeGreaterThan(0)
        expect(found.get(other)!.channels).not.toHaveProperty("importNames")
      })

    yield* index.index()
    yield* expectImported("src/a.ts", "src/b.ts")

    yield* fs.writeFileString("src/main.ts", 'import { fetchInvoice } from "./b.js"\n')
    expect(yield* index.index()).toMatchObject({ processedFiles: 1, reusedFiles: 2 })
    yield* expectImported("src/b.ts", "src/a.ts")

    // The file with the import is not part of this refresh.
    yield* fs.writeFileString("src/a.ts", "export const other = 1 // another shared value\n")
    yield* index.index({ onlyPaths: ["src/a.ts"] })
    yield* expectImported("src/b.ts", "src/a.ts")

    yield* fs.writeFileString("src/main.ts", 'import { fetchInvoice } from "./new.js"\n')
    yield* index.index()
    expect([...(yield* scores).values()].some(({ channels }) => channels.importNames)).toBe(false)
    yield* fs.writeFileString("src/new.ts", "export const added = 1 // a new shared value\n")
    yield* index.index()
    yield* expectImported("src/new.ts", "src/b.ts")

    yield* fs.remove("src/main.ts")
    yield* index.index()
    expect([...(yield* scores).values()].some(({ channels }) => channels.importNames)).toBe(false)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfigJson(),
          "src/a.ts": "export const first = 1 // the shared value\n",
          "src/b.ts": "export const second = 1 // the shared value\n",
          "src/main.ts": 'import { fetchInvoice } from "./a.js"\n',
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("an index of an older content version is read again without new embeddings", () =>
  Effect.gen(function* () {
    const index = yield* IndexProject
    const sql = yield* SqlClient.SqlClient
    yield* index.index()
    yield* sql`UPDATE index_meta SET content_version = 0`
    expect(yield* index.index()).toMatchObject({
      refresh: "full",
      processedFiles: 2,
      cacheMisses: 0,
    })
  }).pipe(
    Effect.provide(
      testLayer({ contents: fixtures, scannerLayer: ScannerLive, embeddingCache: null }),
    ),
    Effect.scoped,
  ),
)

it.effect("the start of a file is embedded with its path and fits into the model", () => {
  const { dense, sparse: _, counted: _counted, ...layers } = recordingEmbedders()
  const embedderLayer = Layer.effect(
    Embedder,
    Effect.map(Embedder, (embedder) => ({
      ...embedder,
      // The chunker counts one token per text. A start of a file needs one per character.
      countTokens: (text: string) =>
        Effect.succeed(text.startsWith("src/dense.txt") ? text.length : 1),
    })),
  ).pipe(Layer.provide(layers.embedderLayer))
  return Effect.gen(function* () {
    const index = yield* IndexProject
    const fs = yield* FileSystem
    yield* index.index()
    const starts = dense.filter((text) => text.startsWith("src/"))
    expect(starts.map((text) => text.length)).toEqual([
      Math.floor("src/dense.txt\n".length + 1500) >> 2,
      "src/long.txt\n".length + 1500,
      "src/short.txt\nshort text".length,
    ])

    dense.length = 0
    yield* fs.writeFileString("src/short.txt", "other text")
    yield* index.index()
    expect(dense).toEqual(["other text", "src/short.txt\nother text"])
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfig(),
          "src/dense.txt": "a".repeat(4000),
          "src/empty.txt": "",
          "src/long.txt": "b".repeat(4000),
          "src/short.txt": "short text",
        },
        scannerLayer: ScannerLive,
        ...layers,
        embedderLayer,
      }),
    ),
    Effect.scoped,
  )
})

it.effect("IndexProject.index splits files again once their parser is installed", () =>
  Effect.gen(function* () {
    const parsers = process.env.PIX_PARSER_DIR
    const empty = mkdtempSync(join(tmpdir(), "pix-no-parsers-"))
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        process.env.PIX_PARSER_DIR = parsers
        rmSync(empty, { recursive: true, force: true })
      }),
    )
    const index = yield* IndexProject
    const store = yield* IndexStore
    const names = Effect.map(store.loadIndexSnapshot(TEST_INDEX_CONTRACT), (snapshot) =>
      Object.keys(Option.getOrThrow(snapshot).identifierIndex.exact),
    )

    process.env.PIX_PARSER_DIR = empty
    const without = yield* index.index()
    expect(without.diagnostics).toMatchObject([{ file: "src/a.ts", parser: "typescript" }])
    expect(yield* names).toEqual([])
    expect((yield* index.index()).refresh).toBe("none")

    process.env.PIX_PARSER_DIR = parsers
    // Only the refresh of the other files was asked for.
    expect((yield* index.index({ onlyPaths: ["*.md"] })).refresh).toBe("none")
    const added = yield* index.index()
    expect(added).toMatchObject({
      refresh: "incremental",
      processedFiles: 1,
      reusedFiles: 1,
      diagnostics: [],
    })
    expect(yield* names).toContain("retry")
    expect((yield* index.index()).refresh).toBe("none")

    // Removing a parser keeps what it contributed.
    process.env.PIX_PARSER_DIR = empty
    expect((yield* index.index()).refresh).toBe("none")
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfig(),
          "src/a.ts": "export function retry() {}",
          "docs/a.md": "# Title",
        },
        scannerLayer: ScannerLive,
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexProject.index names missing parsers before it starts the models", () => {
  const { ref, layer } = silentDisplay()
  let noticesAtStart: readonly unknown[] = []
  const embedderLayer = Layer.effect(
    Embedder,
    Effect.map(Embedder, (embedder) => ({
      ...embedder,
      prepare: Effect.map(Ref.get(ref), (entries) => {
        noticesAtStart = entries.filter(
          (entry) => entry._tag === "log" && entry.message.includes("pix parser add typescript"),
        )
      }),
    })),
  ).pipe(Layer.provide(defaultEmbedderLayer))
  return Effect.gen(function* () {
    vi.stubEnv("PIX_PARSER_DIR", "/nonexistent")
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllEnvs()))
    yield* (yield* IndexProject).index({ brief: true })
    expect(noticesAtStart).toHaveLength(1)

    const last = Effect.map(Ref.get(ref), (entries) => entries.at(-1))
    expect((yield* (yield* IndexProject).index()).refresh).toBe("none")
    expect(yield* last).toMatchObject({ severity: "warn" })
    yield* (yield* IndexProject).index({ brief: true })
    expect(
      (yield* Ref.get(ref)).filter((entry) => "severity" in entry && entry.severity === "warn"),
    ).toHaveLength(2)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: fixtures,
        scannerLayer: ScannerLive,
        displayLayer: layer,
        embedderLayer,
      }),
    ),
    Effect.scoped,
  )
})

it.effect("IndexProject.index recovers when a parser disappears while it runs", () =>
  Effect.gen(function* () {
    const parsers = process.env.PIX_PARSER_DIR
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        process.env.PIX_PARSER_DIR = parsers
      }),
    )
    const index = yield* IndexProject
    // The store still reports the parser, but the chunker does not find it anymore.
    process.env.PIX_PARSER_DIR = "/nonexistent"
    expect((yield* index.index()).diagnostics).toMatchObject([{ parser: "typescript" }])

    process.env.PIX_PARSER_DIR = parsers
    expect(yield* index.index()).toMatchObject({ processedFiles: 1, diagnostics: [] })
    expect((yield* index.index()).refresh).toBe("none")
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": makeConfig(), "src/a.ts": "export function retry() {}" },
        scannerLayer: ScannerLive,
        parserStoreLayer: Layer.mock(ParserStore, {
          usable: () => Effect.succeed(new Set<ParserName>(["typescript"])),
        }),
      }),
    ),
    Effect.scoped,
  ),
)
