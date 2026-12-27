import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"

import {
  makeChunk,
  makeConfigJson,
  makeEmbedding,
  makeStoredChunk,
} from "../../tests/test-utils/fixtures.js"
import { TEST_INDEX_CONTRACT } from "../../tests/test-utils/fixtures.js"
import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { GetStatus } from "../application/get-status.js"
import { fitsContract } from "../domain/index-data.js"
import { IndexStore } from "../domain/ports.js"
import { SPARSE_CONTRACT } from "../domain/sparse.js"
import { buildBm25Index } from "../lib/retrieval/bm25.js"
import { buildImportNameIndex } from "../lib/retrieval/import-names.js"
import { rrfFuse } from "../lib/retrieval/rrf.js"
import { ConfigStoreLive } from "./config-store.js"
import { SqliteIndexStoreBase } from "./sqlite-index-store.js"
import { sqliteIndexDatabaseLayer } from "./sqlite-index-store/client.js"

const indexStoreLayer = (contents: Record<string, string | null> = {}, database = ":memory:") =>
  Layer.provideMerge(
    Layer.provideMerge(
      SqliteIndexStoreBase,
      Layer.merge(ConfigStoreLive, sqliteIndexDatabaseLayer(database)),
    ),
    memoryFsLayer({ ".pix/config.json": makeConfigJson(), ...contents }),
  )

const isLayer = indexStoreLayer()

const makeBasisEmbedding = (x: number, y: number) => {
  const embedding = makeEmbedding(0)
  embedding.vector[0] = x
  embedding.vector[1] = y
  return embedding
}

const makeDeterministicEmbedding = (seed: number) => {
  const embedding = makeEmbedding(0)
  let state = seed
  for (let index = 0; index < embedding.vector.length; index++) {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0
    embedding.vector[index] = state / 0xffff_ffff - 0.5
  }
  return embedding
}

const storeFixture = (
  chunks: ReturnType<typeof makeChunk>[],
  embeddings: ReturnType<typeof makeEmbedding>[],
  diagnostics: Parameters<IndexStore["Service"]["persistIndex"]>[0]["diagnostics"] = [],
) =>
  Effect.gen(function* () {
    const store = yield* IndexStore
    yield* store.persistIndex({
      chunks: chunks.map(
        (chunk, i) => [makeStoredChunk(chunk), embeddings[i]!, { terms: [] }] as const,
      ),
      documentTexts: [],
      identifierIndex: { exact: {}, split: {} },
      fileVectors: [],
      importNames: buildImportNameIndex([]),
      bm25Index: buildBm25Index(chunks.map((chunk, index) => ({ index, text: chunk.text }))),
      files: [],
      ...TEST_INDEX_CONTRACT,
      sparseIdf: [],
      diagnostics,
    })
    return store
  })

it.effect("IndexStore.getStatus returns 0 when no index exists", () =>
  Effect.gen(function* () {
    const result = yield* (yield* GetStatus).getStatus
    expect(result.chunks).toBe(0)
    expect(result.files).toBe(0)
    expect(result.model).toBe("")
    expect(result.lastIndex).toBe(0)
    expect(result.totalLines).toBe(0)
    expect(result.byteSize).toBe(0)
  }).pipe(Effect.provide(testLayer({ cleanStore: true })), Effect.scoped),
)

it.effect("IndexStore.reset returns 0/0/false when no index exists", () =>
  Effect.gen(function* () {
    const store = yield* IndexStore
    const resetResult = yield* store.reset
    expect(resetResult.deletedChunks).toBe(false)
    expect(resetResult.deletedVectors).toBe(false)
    expect(resetResult.freedBytes).toBe(0)
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)

it.effect("IndexStore.persistIndex writes chunks and vectors to index files", () =>
  Effect.gen(function* () {
    const store = yield* storeFixture([makeChunk()], [makeEmbedding()])
    const status = yield* store.getStatus
    expect(status.chunks).toBe(1)
    expect(status.files).toBe(1)
    expect(status.totalLines).toBe(2)
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore round-trips index diagnostics and chunking metadata", () =>
  Effect.gen(function* () {
    const diagnostics = [
      {
        kind: "parser-fallback",
        file: "src/test.ts",
        message: "AST parser failed",
      },
    ] as const
    const store = yield* storeFixture([makeChunk()], [makeEmbedding()], diagnostics)

    expect((yield* store.getStatus).diagnostics).toEqual(diagnostics)
    const snapshot = yield* store.loadIndexSnapshot(TEST_INDEX_CONTRACT)
    expect(snapshot._tag).toBe("Some")
    if (snapshot._tag === "Some") {
      expect(snapshot.value.meta.diagnostics).toEqual(diagnostics)
      expect(snapshot.value.meta.chunkTokens).toBe(512)
    }
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("an index written by a pix version without content versions keeps its vectors", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const store = yield* storeFixture([makeChunk()], [makeEmbedding()])
    const load = Effect.map(store.loadIndexSnapshot(TEST_INDEX_CONTRACT), Option.getOrThrow)
    expect(fitsContract(yield* load, TEST_INDEX_CONTRACT)).toBe(true)

    // Older versions do not name the column when they write, so it gets its default.
    yield* sql`UPDATE index_meta SET content_version = 0`

    const outdated = yield* load
    expect(fitsContract(outdated, TEST_INDEX_CONTRACT)).toBe(false)
    expect(outdated.entries.map(({ vector }) => vector)).toEqual([makeEmbedding().vector])
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.persistIndex stores chunk metadata without source text", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* storeFixture([makeChunk()], [makeEmbedding()])

    const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(chunks)`
    expect(columns.map(({ name }) => name)).not.toContain("text")
    expect(columns.map(({ name }) => name)).not.toContain("context_before")
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore enables SQLite foreign-key enforcement", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly foreignKeys: number }>`PRAGMA foreign_keys`

    expect(rows[0]?.foreignKeys).toBe(1)
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.loadSource hydrates only the requested source range", () =>
  Effect.gen(function* () {
    const store = yield* storeFixture(
      [makeChunk({ file: "src/test.ts", text: "hello", startOffset: 0, endOffset: 5 })],
      [makeEmbedding()],
    )
    const source = yield* store.loadSource({
      file: "src/test.ts",
      startLine: 1,
      endLine: 1,
      startOffset: 0,
      endOffset: 5,
      contentHash: makeStoredChunk({ text: "hello" }).contentHash,
      contextLines: 1,
    })

    expect(source).toEqual({ text: "hello", contextBefore: null, contextAfter: "world" })
  }).pipe(Effect.provide(indexStoreLayer({ "src/test.ts": "hello\nworld" })), Effect.scoped),
)

it.effect("IndexStore.reset deletes index files when they exist", () =>
  Effect.gen(function* () {
    yield* storeFixture([makeChunk()], [makeEmbedding()])
    const store = yield* IndexStore
    const result = yield* store.reset
    expect(result.deletedChunks).toBe(true)
    expect(result.deletedVectors).toBe(true)
    expect(result.freedBytes).toBeGreaterThan(0)
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.persistIndex works when .pix directory already exists", () =>
  Effect.gen(function* () {
    const store = yield* storeFixture([makeChunk()], [makeEmbedding()])
    const status = yield* store.getStatus
    expect(status.chunks).toBe(1)
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)

it.effect("IndexStore.persistIndex removes obsolete generated flat files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    yield* storeFixture([makeChunk()], [makeEmbedding()])
    for (const path of [
      ".pix/chunks.jsonl",
      ".pix/vectors.bin",
      ".pix/index-meta.json",
      ".pix/bm25.json",
      ".pix/identifiers.json",
      ".pix/files.jsonl",
      ".pix/embedding-cache.jsonl",
    ]) {
      expect(yield* fs.exists(path)).toBe(false)
    }
  }).pipe(
    Effect.provide(
      indexStoreLayer({
        ".pix/chunks.jsonl": "old",
        ".pix/vectors.bin": "old",
        ".pix/index-meta.json": "old",
        ".pix/bm25.json": "old",
        ".pix/identifiers.json": "old",
        ".pix/files.jsonl": "old",
        ".pix/embedding-cache.jsonl": "old",
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("IndexStore rejects malformed chunk rows through SQLite constraints", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const store = yield* storeFixture(
      [makeChunk(), makeChunk({ id: "a2", idx: 1, text: "line1\nline2" })],
      [makeEmbedding(0.1), makeEmbedding(0.1)],
    )

    const insert = yield* Effect.result(
      sql`INSERT INTO chunks (ordinal, id) VALUES (99, 'malformed')`,
    )
    expect(insert._tag).toBe("Failure")

    const status = yield* store.getStatus
    expect(status.chunks).toBe(2)
    expect(status.totalLines).toBe(4)
    expect(status.files).toBe(1)
    expect(status.validationErrors).toEqual([])
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.persistIndex stores BM25 in SQLite", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* storeFixture([makeChunk()], [makeEmbedding()])
    const rows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM retrieval_indexes WHERE bm25_json IS NOT NULL
    `
    expect(rows[0]?.count).toBe(1)
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.loadSearchData returns bm25Index after indexing", () =>
  Effect.gen(function* () {
    yield* storeFixture(
      [
        makeChunk({ id: "a1", idx: 0, text: "function handleRequest(req)" }),
        makeChunk({ id: "a2", idx: 1, text: "const x = 1" }),
      ],
      [makeEmbedding(0.1), makeEmbedding(0.1)],
    )
    const store = yield* IndexStore
    const data = yield* store.loadSearchData
    expect(data.entries).toHaveLength(2)
    expect(data.bm25Index).not.toBeNull()
    expect(data.bm25Index!.chunkLengths).toHaveLength(2)
    expect(data.bm25Index!.chunkLengths).toEqual([4, 3])
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.searchDense uses the ordinal as deterministic tie-breaker", () =>
  Effect.gen(function* () {
    const store = yield* storeFixture(
      [makeChunk({ id: "first" }), makeChunk({ id: "second", idx: 1 })],
      [makeBasisEmbedding(1, 0), makeBasisEmbedding(1, 0)],
    )
    const results = yield* store.searchDense(makeBasisEmbedding(1, 0))
    expect(results.map(({ chunkIndex }) => chunkIndex)).toEqual([0, 1])
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)

it.effect("IndexStore.searchDense rejects a query with the wrong dimensions", () =>
  Effect.gen(function* () {
    const store = yield* storeFixture([makeChunk()], [makeEmbedding()])
    const result = yield* Effect.result(store.searchDense({ vector: new Float32Array(3), dims: 3 }))
    expect(result._tag).toBe("Failure")
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)

it.effect("IndexStore.searchSparse executes exact IDF-weighted inner product in SQLite", () =>
  Effect.gen(function* () {
    const store = yield* IndexStore
    yield* store.persistIndex({
      chunks: [
        [makeStoredChunk({ id: "first" }), makeEmbedding(), { terms: [{ tokenId: 7, weight: 2 }] }],
        [
          makeStoredChunk({ id: "second", idx: 1 }),
          makeEmbedding(),
          { terms: [{ tokenId: 7, weight: 1 }] },
        ],
      ],
      documentTexts: [],
      identifierIndex: { exact: {}, split: {} },
      fileVectors: [],
      importNames: buildImportNameIndex([]),
      bm25Index: { avgChunkLength: 0, chunkLengths: [], docFreqs: {}, chunkTfs: {} },
      files: [],
      ...TEST_INDEX_CONTRACT,
      sparseIdf: [{ tokenId: 7, weight: 3 }],
    })

    const results = yield* store.searchSparse({
      tokenIds: [7],
      contract: SPARSE_CONTRACT,
    })
    expect(results).toEqual([
      { chunkIndex: 0, score: 6 },
      { chunkIndex: 1, score: 3 },
    ])
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)

it.effect("IndexStore.persistIndex replaces sparse postings without stale terms", () =>
  Effect.gen(function* () {
    const store = yield* IndexStore
    const persist = (tokenId: number) =>
      store.persistIndex({
        chunks: [[makeStoredChunk(), makeEmbedding(), { terms: [{ tokenId, weight: 1 }] }]],
        documentTexts: [],
        identifierIndex: { exact: {}, split: {} },
        fileVectors: [],
        importNames: buildImportNameIndex([]),
        bm25Index: { avgChunkLength: 0, chunkLengths: [], docFreqs: {}, chunkTfs: {} },
        files: [],
        ...TEST_INDEX_CONTRACT,
        sparseIdf: [
          { tokenId: 7, weight: 1 },
          { tokenId: 8, weight: 1 },
        ],
      })

    yield* persist(7)
    yield* persist(8)

    expect(yield* store.searchSparse({ tokenIds: [7], contract: SPARSE_CONTRACT })).toEqual([])
    expect(yield* store.searchSparse({ tokenIds: [8], contract: SPARSE_CONTRACT })).toEqual([
      { chunkIndex: 0, score: 1 },
    ])
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)

it.effect("IndexStore.searchSparse rejects a mismatched query contract", () =>
  Effect.gen(function* () {
    const store = yield* storeFixture([makeChunk()], [makeEmbedding()])
    const result = yield* Effect.result(
      store.searchSparse({
        tokenIds: [7],
        contract: { ...SPARSE_CONTRACT, idfRevision: "different" },
      }),
    )
    expect(result._tag).toBe("Failure")
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)

for (const vectorSearch of [
  { mode: "turboquant" as const, turboQuantThreshold: 50_000 },
  { mode: "auto" as const, turboQuantThreshold: 1 },
]) {
  it.effect(`IndexStore.searchDense supports ${vectorSearch.mode} scans`, () =>
    Effect.gen(function* () {
      const store = yield* storeFixture(
        [makeChunk({ id: "nearest" }), makeChunk({ id: "other", idx: 1 })],
        [makeBasisEmbedding(1, 0), makeBasisEmbedding(0, 1)],
      )
      const results = yield* store.searchDense(makeBasisEmbedding(1, 0))
      expect(results[0]?.chunkIndex).toBe(0)
    }).pipe(
      Effect.provide(indexStoreLayer({ ".pix/config.json": makeConfigJson({ vectorSearch }) })),
      Effect.scoped,
    ),
  )
}

it.effect("IndexStore persists completed TurboQuant builds in index metadata", () =>
  Effect.gen(function* () {
    yield* storeFixture([makeChunk()], [makeEmbedding()])
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly quantized: number }>`
      SELECT quantized FROM index_meta WHERE id = 1
    `
    expect(rows[0]?.quantized).toBe(1)
  }).pipe(
    Effect.provide(
      indexStoreLayer({
        ".pix/config.json": makeConfigJson({
          vectorSearch: { mode: "turboquant", turboQuantThreshold: 50_000 },
        }),
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("a reopened TurboQuant index returns the same ranking", () =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => mkdtempSync(join(tmpdir(), "pix-turboquant-"))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    )
    const vectorSearch = { mode: "turboquant" as const, turboQuantThreshold: 50_000 }
    /** Use a connection of its own, like a separate pix process. */
    const open = () =>
      indexStoreLayer(
        { ".pix/config.json": makeConfigJson({ vectorSearch }) },
        join(directory, "index.db"),
      )
    const embeddings = Array.from({ length: 32 }, (_, index) =>
      makeDeterministicEmbedding(index + 1),
    )
    const chunks = embeddings.map((_, index) => makeChunk({ id: `stored-${index}`, idx: index }))
    const query = makeDeterministicEmbedding(7)

    const first = yield* storeFixture(chunks, embeddings).pipe(
      Effect.flatMap((store) => store.searchDense(query)),
      Effect.provide(open()),
    )
    const reopened = yield* Effect.flatMap(IndexStore, (store) => store.searchDense(query)).pipe(
      Effect.provide(open()),
    )

    expect(first[0]?.chunkIndex).toBe(6)
    expect(reopened).toEqual(first)
  }).pipe(Effect.scoped),
)

it.effect("TurboQuant preserves useful dense and fused top-10 recall", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const embeddings = Array.from({ length: 128 }, (_, index) =>
      makeDeterministicEmbedding(index + 1),
    )
    const chunks = embeddings.map((_, index) => makeChunk({ id: `recall-${index}`, idx: index }))
    const store = yield* storeFixture(chunks, embeddings)
    const query = makeDeterministicEmbedding(42)
    const exact = (yield* store.searchDense(query)).slice(0, 10)

    yield* fs.writeFileString(
      ".pix/config.json",
      makeConfigJson({
        vectorSearch: { mode: "turboquant", turboQuantThreshold: 50_000 },
      }),
    )
    const approximate = (yield* store.searchDense(query)).slice(0, 10)
    const exactIds = new Set(exact.map(({ chunkIndex }) => chunkIndex))
    const denseRecall = approximate.filter(({ chunkIndex }) => exactIds.has(chunkIndex)).length / 10

    const lexical = exact.filter((_, index) => index % 2 === 0)
    const exactFused = rrfFuse([lexical, exact], [1, 1]).slice(0, 10)
    const approximateFused = rrfFuse([lexical, approximate], [1, 1]).slice(0, 10)
    const exactFusedIds = new Set(exactFused.map(({ chunkIndex }) => chunkIndex))
    const fusedAgreement =
      approximateFused.filter(({ chunkIndex }) => exactFusedIds.has(chunkIndex)).length / 10

    expect(denseRecall).toBeGreaterThanOrEqual(0.7)
    expect(fusedAgreement).toBeGreaterThanOrEqual(0.7)
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)

it.effect("IndexStore.reset deletes active retrieval indexes", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* storeFixture([makeChunk()], [makeEmbedding()])
    const store = yield* IndexStore
    yield* store.reset
    const rows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM retrieval_indexes
    `
    expect(rows[0]?.count).toBe(0)
    const sparseMeta = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM sparse_index_meta
    `
    expect(sparseMeta[0]?.count).toBe(0)
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.loadSearchData fails when retrieval indexes are missing", () =>
  Effect.gen(function* () {
    yield* storeFixture([makeChunk()], [makeEmbedding()])
    const sql = yield* SqlClient.SqlClient
    yield* sql`DELETE FROM retrieval_indexes`
    const store = yield* IndexStore
    const result = yield* Effect.result(store.loadSearchData)
    expect(result._tag).toBe("Failure")
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.persistIndex rolls back when a chunk is invalid", () =>
  Effect.gen(function* () {
    const store = yield* storeFixture(
      [makeChunk({ id: "committed", text: "committed" })],
      [makeEmbedding()],
    )

    const result = yield* Effect.result(
      store.persistIndex({
        chunks: [
          [makeStoredChunk({ id: "replacement" }), makeEmbedding(), { terms: [] }],
          [
            makeStoredChunk({ id: "invalid", idx: 1 }),
            { ...makeEmbedding(), vector: new Float32Array(3) },
            { terms: [] },
          ],
        ],
        documentTexts: [],
        identifierIndex: { exact: {}, split: {} },
        fileVectors: [],
        importNames: buildImportNameIndex([]),
        bm25Index: { avgChunkLength: 0, chunkLengths: [], docFreqs: {}, chunkTfs: {} },
        files: [],
        ...TEST_INDEX_CONTRACT,
        sparseIdf: [],
      }),
    )
    expect(result._tag).toBe("Failure")

    const data = yield* store.loadSearchData
    expect(data.entries.map(({ id }) => id)).toEqual(["committed"])
  }).pipe(Effect.provide(isLayer), Effect.scoped),
)

it.effect("IndexStore.searchFiles returns the closest files and forgets them on reset", () =>
  Effect.gen(function* () {
    const store = yield* IndexStore
    const [near, far, opposite] = [
      makeBasisEmbedding(1, 0.1),
      makeBasisEmbedding(0.1, 1),
      makeBasisEmbedding(-1, 0),
    ]
    const persist = store.persistIndex({
      chunks: [[makeStoredChunk(makeChunk({ file: "near.ts" })), near, { terms: [] }]],
      fileVectors: [
        { file: "far.ts", contentHash: "1", vector: far.vector },
        { file: "near.ts", contentHash: "2", vector: near.vector },
        { file: "opposite.ts", contentHash: "3", vector: opposite.vector },
      ],
      documentTexts: [],
      identifierIndex: { exact: {}, split: {} },
      importNames: buildImportNameIndex([]),
      bm25Index: buildBm25Index([{ index: 0, text: "hello" }]),
      files: [],
      ...TEST_INDEX_CONTRACT,
      sparseIdf: [],
    })
    const stats = yield* persist
    expect((yield* store.getStatus).byteSize).toBe(stats.byteSize)
    expect(stats.byteSize).toBe(4 * 320 * Float32Array.BYTES_PER_ELEMENT)

    const query = makeBasisEmbedding(1, 0)
    const found = yield* store.searchFiles(query, 10)
    expect(found.map(({ file }) => file)).toEqual(["near.ts", "far.ts"])
    expect(found[0]!.score).toBeCloseTo(1 / Math.hypot(1, 0.1))
    expect(yield* store.searchFiles(query, 1)).toEqual([found[0]])

    yield* store.reset
    expect((yield* Effect.flip(store.searchFiles(query, 10)))._tag).toBe("NoIndexError")
    yield* persist
    expect(yield* store.searchFiles(query, 10)).toHaveLength(2)
  }).pipe(Effect.provide(indexStoreLayer()), Effect.scoped),
)
