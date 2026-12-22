import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NodeServices } from "@effect/platform-node"
import { afterEach, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Stream } from "effect"

import {
  makeChunk,
  makeEmbedding,
  makeStoredChunk,
  TEST_SPARSE_CONTRACT,
} from "../../tests/test-utils/fixtures.js"
import { ONNX_CONFIG } from "../domain/config.js"
import { ConfigStore, IndexStore } from "../domain/ports.js"
import { buildBm25Index } from "../lib/retrieval/bm25.js"
import { sqliteIndexStoreLayer } from "./sqlite-index-store.js"
import { sqliteIndexDatabaseLayer } from "./sqlite-index-store/client.js"

/**
 * Base indexes depend on hard links and on several database files, so these tests use real
 * directories with the few files Git writes for a worktree.
 */

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

const makeRepository = (gitDirectory = "main/.git") => {
  const root = mkdtempSync(join(tmpdir(), "pix-base-"))
  directories.push(root)
  mkdirSync(join(root, gitDirectory), { recursive: true })
  return {
    main: join(root, "main"),
    sharedDirectory: join(root, gitDirectory, "pix"),
    addWorktree: (name: string) => {
      const metadata = join(root, gitDirectory, "worktrees", name)
      mkdirSync(metadata, { recursive: true })
      writeFileSync(join(metadata, "commondir"), "../..\n")
      mkdirSync(join(root, name))
      writeFileSync(join(root, name, ".git"), `gitdir: ${metadata}\n`)
      return join(root, name)
    },
  }
}

/** Run one step on the index of a checkout, like a separate pix process. */
const inCheckout = <A, E>(
  directory: string,
  use: (store: IndexStore["Service"]) => Effect.Effect<A, E>,
  config = ONNX_CONFIG,
) =>
  Effect.flatMap(IndexStore, use).pipe(
    Effect.provide(
      sqliteIndexStoreLayer(directory).pipe(
        Layer.provide(
          Layer.merge(
            sqliteIndexDatabaseLayer(join(directory, ".pix", "index.db")),
            Layer.mock(ConfigStore, { readConfig: Effect.succeed(config) }),
          ),
        ),
        Layer.provide(NodeServices.layer),
      ),
    ),
    Effect.scoped,
  )

/** Index files with one chunk each, the way `pix index` does: load the snapshot, then commit. */
const indexFiles = (directory: string, files: Record<string, string>, config = ONNX_CONFIG) =>
  inCheckout(
    directory,
    (store) =>
      Effect.gen(function* () {
        const snapshot = yield* store.loadIndexSnapshot
        const chunks = Object.entries(files).map(([file, text]) =>
          makeChunk({ id: `${file}:0:${text.length}`, file, text, endOffset: text.length }),
        )
        yield* store.persistIndex({
          model: config.embedder.model,
          chunks: Stream.succeed(
            chunks.map((chunk) => {
              const embedding = makeEmbedding(0.01)
              embedding.vector[chunk.text.length] = 1
              const terms = [{ tokenId: chunk.text.length, weight: 2 }]
              return [makeStoredChunk(chunk), embedding, { terms }] as const
            }),
          ),
          identifierIndex: { exact: {}, split: {} },
          bm25Index: buildBm25Index(chunks.map(({ text }, index) => ({ index, text }))),
          files: chunks.map((chunk) => ({
            file: chunk.file,
            mtimeMs: 5,
            size: chunk.text.length,
            contentHash: makeStoredChunk(chunk).contentHash,
          })),
          dims: 384,
          dtype: "fp32",
          chunkTokens: 512,
          sparseContract: TEST_SPARSE_CONTRACT,
          sparseIdf: Array.from({ length: 50 }, (_, tokenId) => ({ tokenId, weight: 1.5 })),
        })
        return Option.getOrUndefined(snapshot)
      }),
    config,
  )

/** Everything a query or the next refresh can observe. */
const observe = (directory: string) =>
  inCheckout(directory, (store) =>
    Effect.gen(function* () {
      const query = makeEmbedding(0.01)
      query.vector[3] = 1
      const { lastIndex: _, ...status } = yield* store.getStatus
      const { meta, ...snapshot } = Option.getOrThrow(yield* store.loadIndexSnapshot)
      return {
        status,
        dims: meta.dims,
        snapshot,
        search: yield* store.loadSearchData,
        dense: yield* store.searchDense(query),
        sparse: yield* store.searchSparse({
          tokenIds: [3, 4, 5, 49, 9999],
          contract: TEST_SPARSE_CONTRACT,
        }),
      }
    }),
  )

const manyFiles = Object.fromEntries(
  Array.from({ length: 20 }, (_, index) => [
    `src/${String(index).padStart(2, "0")}.ts`,
    "x".repeat(index + 1),
  ]),
)
const withoutFirst = Object.fromEntries(Object.entries(manyFiles).slice(1))
const baseLink = (directory: string) => join(directory, ".pix", "base.db")

it.effect("a worktree stores only its changes and reads like a complete index", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    const worktree = repository.addWorktree("w")
    const changed = { "src/00a.ts": "new", ...withoutFirst, "src/05.ts": "other" }
    yield* indexFiles(repository.main, manyFiles)

    const start = yield* indexFiles(worktree, changed)
    expect(start?.entries).toHaveLength(20)
    expect(start?.files.every((file) => file.mtimeMs === -1)).toBe(true)

    const standalone = makeRepository()
    yield* indexFiles(standalone.main, changed)
    expect(yield* observe(worktree)).toEqual(yield* observe(standalone.main))
    expect(existsSync(baseLink(standalone.main))).toBe(false)
    expect(statSync(baseLink(worktree)).nlink).toBe(2)

    // Refreshes keep the base, also when a file returns to its content there.
    yield* indexFiles(worktree, manyFiles)
    expect(yield* observe(worktree)).toEqual(yield* observe(repository.main))
  }),
)

it.effect("a newer base does not change worktrees that use the previous one", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    const first = repository.addWorktree("first")
    yield* indexFiles(repository.main, manyFiles)
    yield* indexFiles(first, manyFiles)
    const before = yield* observe(first)

    // One of 20 files keeps the base, a complete change replaces it.
    yield* indexFiles(repository.main, { ...manyFiles, "src/03.ts": "edited" })
    const second = repository.addWorktree("second")
    yield* indexFiles(second, manyFiles)
    expect(statSync(baseLink(second)).ino).toBe(statSync(baseLink(first)).ino)

    yield* indexFiles(repository.main, { "src/only.ts": "abc" })
    const third = repository.addWorktree("third")
    const start = yield* indexFiles(third, { "src/only.ts": "abc" })
    expect(start?.files.map(({ file }) => file)).toEqual(["src/only.ts"])
    expect(yield* observe(first)).toEqual(before)
  }),
)

it.effect("a missing or damaged base leads to a new index instead of wrong results", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    const worktree = repository.addWorktree("w")
    yield* indexFiles(repository.main, manyFiles)
    for (const damage of [
      () => rmSync(baseLink(worktree)),
      () => {
        rmSync(baseLink(worktree))
        writeFileSync(baseLink(worktree), "not a database")
      },
    ]) {
      yield* indexFiles(worktree, manyFiles)
      damage()
      const fresh = yield* inCheckout(worktree, (store) => store.getFreshStatus(() => true))
      expect(Option.isNone(fresh)).toBe(true)
      yield* indexFiles(worktree, manyFiles)
      expect(yield* observe(worktree)).toEqual(yield* observe(repository.main))
    }
  }),
)

it.effect("worktrees of a bare repository share the first index", () =>
  Effect.gen(function* () {
    const repository = makeRepository("repo.git")
    const first = repository.addWorktree("first")
    const second = repository.addWorktree("second")
    expect(yield* indexFiles(first, manyFiles)).toBeUndefined()
    expect(existsSync(baseLink(first))).toBe(false)
    expect((yield* indexFiles(second, manyFiles))?.entries).toHaveLength(20)
    expect(yield* observe(second)).toEqual(yield* observe(first))
  }),
)

it.effect("another model or quantized search does not use the base", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    yield* indexFiles(repository.main, manyFiles)
    const { embedder, vectorSearch } = ONNX_CONFIG
    for (const [name, config] of [
      ["model", { ...ONNX_CONFIG, embedder: { ...embedder, model: "other" } }],
      ["quantized", { ...ONNX_CONFIG, vectorSearch: { ...vectorSearch, mode: "turboquant" } }],
    ] as const) {
      const worktree = repository.addWorktree(name)
      expect(yield* indexFiles(worktree, manyFiles, config)).toBeUndefined()
      expect(existsSync(baseLink(worktree))).toBe(false)
    }
  }),
)
