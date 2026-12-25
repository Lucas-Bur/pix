import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

import { NodeServices } from "@effect/platform-node"
import { afterEach, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"

import {
  makeChunk,
  makeEmbedding,
  makeStoredChunk,
  TEST_INDEX_CONTRACT,
} from "../../tests/test-utils/fixtures.js"
import { DEFAULT_CONFIG, type Config } from "../domain/config.js"
import type { IndexDiagnostic } from "../domain/diagnostics.js"
import type { IndexContract } from "../domain/index-data.js"
import { ConfigStore, IndexStore } from "../domain/ports.js"
import { SPARSE_CONTRACT } from "../domain/sparse.js"
import { buildBm25Index } from "../lib/retrieval/bm25.js"
import { buildImportNameIndex } from "../lib/retrieval/import-names.js"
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
  config = DEFAULT_CONFIG,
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
const indexFiles = (
  directory: string,
  files: Record<string, string>,
  contract: IndexContract = TEST_INDEX_CONTRACT,
  config = DEFAULT_CONFIG,
  diagnostics: readonly IndexDiagnostic[] = [],
) =>
  inCheckout(
    directory,
    (store) =>
      Effect.gen(function* () {
        const snapshot = yield* store.loadIndexSnapshot(contract)
        const chunks = Object.entries(files).map(([file, text]) =>
          makeChunk({
            id: `${file}:0:${text.length}`,
            file,
            text,
            endOffset: text.length,
            ...(file.endsWith(".pdf") && { page: 1 }),
          }),
        )
        yield* store.persistIndex({
          ...contract,
          chunks: chunks.map((chunk) => {
            const embedding = makeEmbedding(0.01)
            embedding.vector[chunk.text.length] = 1
            const terms = [{ tokenId: chunk.text.length, weight: 2 }]
            return [makeStoredChunk(chunk), embedding, { terms }] as const
          }),
          documentTexts: chunks.flatMap(({ file, text, page }) => (page ? [{ file, text }] : [])),
          identifierIndex: { exact: {}, split: {} },
          fileVectors: chunks.map(({ file, text }) => {
            const { vector } = makeEmbedding(0.01)
            vector[text.length] = 1
            return { file, contentHash: `${file}:${text}`, vector }
          }),
          importNames: buildImportNameIndex([]),
          bm25Index: buildBm25Index(chunks.map(({ text }, index) => ({ index, text }))),
          files: chunks.map((chunk) => ({
            file: chunk.file,
            mtimeMs: 5,
            size: chunk.text.length,
            contentHash: makeStoredChunk(chunk).contentHash,
            module: { imports: [{ from: "./other", names: [chunk.file] }] },
          })),
          sparseIdf: Array.from({ length: 50 }, (_, tokenId) => ({ tokenId, weight: 1.5 })),
          diagnostics,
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
      const { meta, ...snapshot } = Option.getOrThrow(
        yield* store.loadIndexSnapshot(TEST_INDEX_CONTRACT),
      )
      return {
        status,
        dims: meta.dims,
        snapshot,
        search: yield* store.loadSearchData,
        dense: yield* store.searchDense(query),
        files: yield* store.searchFiles(query, 10),
        sparse: yield* store.searchSparse({
          tokenIds: [3, 4, 5, 49, 9999],
          contract: SPARSE_CONTRACT,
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

it.effect("a worktree reads the text of unchanged PDFs from the base", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    const worktree = repository.addWorktree("w")
    const changed = { "a.pdf": "same", "b.pdf": "edited" }
    yield* indexFiles(repository.main, { "a.pdf": "same", "b.pdf": "original" })
    const start = yield* indexFiles(worktree, changed)
    expect(start?.documentTexts).toHaveLength(2)

    const standalone = makeRepository()
    yield* indexFiles(standalone.main, changed)
    expect(yield* observe(worktree)).toEqual(yield* observe(standalone.main))
    const database = new DatabaseSync(join(worktree, ".pix", "index.db"), { readOnly: true })
    const own = database.prepare("SELECT file FROM document_texts").all()
    database.close()
    expect(own.map(({ file }) => file)).toEqual(["b.pdf"])

    for (const [file, text] of Object.entries(changed)) {
      const { endOffset, startLine, endLine, contentHash } = makeStoredChunk(
        makeChunk({ file, text, endOffset: text.length }),
      )
      const request = { file, startLine, endLine, startOffset: 0, endOffset, contentHash, page: 1 }
      const source = yield* inCheckout(worktree, (store) =>
        store.loadSource({ ...request, contextLines: 0 }),
      )
      expect(source.text).toBe(text)
      const load = (store: IndexStore["Service"]) => store.loadVectors(file)
      expect(yield* inCheckout(worktree, load)).toHaveLength(1)
      expect(yield* inCheckout(worktree, load)).toEqual(yield* inCheckout(standalone.main, load))
    }
  }),
)

it.effect("the text of a deleted or changed PDF leaves the files of the index", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    const { main, sharedDirectory } = repository
    const worktree = repository.addWorktree("w")
    const secret = `private ${"words of the manual ".repeat(500)}`
    const pdfs = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`${index}.pdf`, `${secret} ${index}`]),
    )
    const contains = (directory: string) =>
      readdirSync(directory).some((file) => {
        const path = join(directory, file)
        return statSync(path).isFile() && readFileSync(path).includes("words of the manual")
      })
    yield* indexFiles(main, pdfs)
    yield* indexFiles(worktree, pdfs)
    expect([main, worktree].map((path) => contains(join(path, ".pix")))).toEqual([true, true])
    expect(contains(sharedDirectory)).toBe(true)

    // Another process, such as an MCP server, keeps the index open and its log in place.
    yield* inCheckout(main, () =>
      Effect.gen(function* () {
        yield* indexFiles(main, { "0.pdf": "new", "a.ts": "code" })
        expect(contains(join(main, ".pix"))).toBe(false)
        expect(contains(sharedDirectory)).toBe(false)

        yield* indexFiles(main, pdfs)
        yield* inCheckout(main, (store) => store.reset)
        expect(contains(join(main, ".pix"))).toBe(false)
      }),
    )
    // The worktree still has these PDFs, until its own index is reset.
    yield* inCheckout(worktree, (store) => store.reset)
    expect(contains(join(worktree, ".pix"))).toBe(false)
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

it.effect("a worktree moves to the new base when its own is lost or from an older version", () =>
  Effect.gen(function* () {
    for (const damage of [
      (worktree: string) => rmSync(baseLink(worktree)),
      (worktree: string) => {
        // Also outdates the shared base, because both are links to one file.
        const base = new DatabaseSync(baseLink(worktree))
        base.exec("DELETE FROM pix_migrations WHERE migration_id > 1")
        base.close()
      },
    ]) {
      const repository = makeRepository()
      const worktree = repository.addWorktree("w")
      yield* indexFiles(repository.main, manyFiles)
      yield* indexFiles(worktree, manyFiles)
      // Another worktree replaces the shared base, because the main checkout changed completely.
      yield* indexFiles(repository.main, { "src/only.ts": "abc" })
      yield* indexFiles(repository.addWorktree("other"), { "src/only.ts": "abc" })

      damage(worktree)
      expect((yield* indexFiles(worktree, manyFiles))?.entries).toHaveLength(1)
      yield* indexFiles(repository.main, manyFiles)
      expect(yield* observe(worktree)).toEqual(yield* observe(repository.main))
    }
  }),
)

it.effect("a worktree checks files itself that the main checkout skipped as secrets", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    yield* indexFiles(repository.main, manyFiles, TEST_INDEX_CONTRACT, DEFAULT_CONFIG, [
      { kind: "skipped-secret", file: "src/00.ts", message: "secret", startLine: 1 },
    ])
    const start = yield* indexFiles(repository.addWorktree("w"), manyFiles)
    expect(start?.files.map(({ file }) => file)).toEqual(Object.keys(withoutFirst))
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

it.effect("an index with other settings or quantized search does not use the base", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    yield* indexFiles(repository.main, manyFiles)
    const quantized: Config = {
      ...DEFAULT_CONFIG,
      vectorSearch: { ...DEFAULT_CONFIG.vectorSearch, mode: "turboquant" },
    }
    const otherSparse = { ...SPARSE_CONTRACT, modelRevision: "other" }
    for (const [name, change, config] of [
      ["model", { model: "other" }, DEFAULT_CONFIG],
      ["tokens", { chunkTokens: 256 }, DEFAULT_CONFIG],
      ["sparse", { sparseContract: otherSparse }, DEFAULT_CONFIG],
      ["quantized", {}, quantized],
    ] as const) {
      const worktree = repository.addWorktree(name)
      const contract = { ...TEST_INDEX_CONTRACT, ...change }
      expect(yield* indexFiles(worktree, manyFiles, contract, config), name).toBeUndefined()
      expect(existsSync(baseLink(worktree)), name).toBe(false)
    }
  }),
)

it.effect("a reset of the main checkout keeps its old content out of new worktrees", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    const first = repository.addWorktree("first")
    yield* indexFiles(repository.main, manyFiles)
    yield* indexFiles(first, manyFiles)
    const before = yield* observe(first)
    expect(readdirSync(repository.sharedDirectory)).toHaveLength(1)

    yield* inCheckout(repository.main, (store) => store.reset)
    expect(readdirSync(repository.sharedDirectory)).toHaveLength(0)
    expect(yield* observe(first)).toEqual(before)
    const second = repository.addWorktree("second")
    expect(yield* indexFiles(second, manyFiles)).toBeUndefined()

    yield* inCheckout(first, (store) => store.reset)
    expect(existsSync(baseLink(first))).toBe(false)
  }),
)

it.effect("a new worktree gets files that were split again after a parser was installed", () =>
  Effect.gen(function* () {
    const repository = makeRepository()
    const missing = Object.keys(manyFiles).map((file) => ({
      kind: "parser-fallback" as const,
      file,
      message: "not installed",
      parser: "typescript" as const,
    }))
    yield* indexFiles(repository.main, manyFiles, TEST_INDEX_CONTRACT, DEFAULT_CONFIG, missing)
    const before = yield* indexFiles(repository.addWorktree("before"), manyFiles)
    expect(before?.meta.diagnostics).toHaveLength(20)

    yield* indexFiles(repository.main, manyFiles)
    const after = yield* indexFiles(repository.addWorktree("after"), manyFiles)
    expect(after?.meta.diagnostics).toEqual([])
  }),
)
