import { expect, it } from "@effect/vitest"
import { Cause, Effect, Exit, Layer } from "effect"
import { FetchHttpClient } from "effect/http"

import {
  makeChunk,
  makeEmbedding,
  makeConfigJson,
  makeStoredChunk,
} from "../../tests/test-utils/fixtures.js"
import { TEST_INDEX_CONTRACT } from "../../tests/test-utils/fixtures.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { DEFAULT_CONFIG } from "../domain/config.js"
import { ModelMismatchError, NoIndexError } from "../domain/errors.js"
import { ConfigStore, Embedder, IndexStore, SparseEmbedder } from "../domain/ports.js"
import type { SearchOptions } from "../domain/ports.js"
import { SPARSE_CONTRACT } from "../domain/sparse.js"
import type { SparseVector } from "../domain/sparse.js"
import { buildBm25Index } from "../lib/retrieval/bm25.js"
import { buildImportNameIndex } from "../lib/retrieval/import-names.js"
import { QueryProject } from "./query-project.js"

const nonZeroEmbedder = Layer.succeed(Embedder, {
  limits: {
    model: "test-model",
    maxInputTokens: 512,
  },
  countTokens: () => Effect.succeed(1),
  embed: () =>
    Effect.succeed({
      vector: new Float32Array(320).fill(0.15),
      dims: 320,
    }),
  batch: (texts: readonly string[]) =>
    Effect.succeed(
      texts.map(() => ({
        vector: new Float32Array(320).fill(0.15),
        dims: 320,
      })),
    ),
  getDevice: Effect.succeed(undefined),
})

const hybridLayer = testLayer({
  contents: { ".pix/config.json": makeConfigJson() },
  embedderLayer: nonZeroEmbedder,
})

it.effect("QueryProject.queryProject fails with NoIndexError when no index exists", () =>
  Effect.gen(function* () {
    const error = yield* Effect.flip((yield* QueryProject).queryProject("test", { topK: 5 }))
    expect(error).toBeInstanceOf(NoIndexError)
  }).pipe(Effect.provide(testLayer({})), Effect.scoped),
)

const indexFixture = (
  chunks: Array<ReturnType<typeof makeChunk>>,
  embeddings: Array<ReturnType<typeof makeEmbedding>>,
  sparseVectors: readonly SparseVector[] = chunks.map(() => ({ terms: [] })),
  sparseIdf: Parameters<IndexStore["Service"]["persistIndex"]>[0]["sparseIdf"] = [],
  fileVectors: Parameters<IndexStore["Service"]["persistIndex"]>[0]["fileVectors"] = [],
) =>
  Effect.gen(function* () {
    const store = yield* IndexStore
    yield* store.persistIndex({
      chunks: chunks.map(
        (chunk, i) => [makeStoredChunk(chunk), embeddings[i]!, sparseVectors[i]!] as const,
      ),
      documentTexts: [],
      identifierIndex: { exact: {}, split: {} },
      fileVectors,
      importNames: buildImportNameIndex([]),
      bm25Index: buildBm25Index(chunks.map((chunk, index) => ({ index, text: chunk.text }))),
      files: [],
      ...TEST_INDEX_CONTRACT,
      sparseIdf,
    })
  })

it.effect(
  "changing the shared reranker setting reorders the shortlist before a metadata-only cutoff",
  () => {
    const first = makeChunk({ file: "first.ts", text: "hello" })
    const second = makeChunk({ id: "b2", idx: 1, file: "second.ts", text: "other" })
    const fetchReranker: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      expect(request.url).toBe("http://127.0.0.1:8091/v1/rerank")
      expect(await request.json()).toMatchObject({ query: "hello", documents: ["hello", "other"] })
      return Response.json({
        results: [
          { index: 0, relevance_score: 0.1 },
          { index: 1, relevance_score: 0.9 },
        ],
      })
    }
    return Effect.gen(function* () {
      yield* indexFixture([first, second], [makeEmbedding(), makeEmbedding()])
      const project = yield* QueryProject
      const store = yield* ConfigStore
      const options = { topK: 1, noContent: true }
      expect((yield* project.queryProject("hello", options)).results[0]?.file).toBe(first.file)
      const reranker = { url: "http://127.0.0.1:8091", candidates: 2, managed: false }
      yield* store.writeConfig({ ...DEFAULT_CONFIG, reranker })
      expect((yield* project.queryProject("hello", options)).results[0]).toMatchObject({
        rank: 1,
        rerankScore: 0.9,
        file: second.file,
        text: null,
      })
      yield* store.writeConfig({ ...DEFAULT_CONFIG, reranker: { ...reranker, enabled: false } })
      const [fused] = (yield* project.queryProject("hello", options)).results
      expect(fused).toMatchObject({ rank: 1, file: first.file })
      expect(fused).not.toHaveProperty("rerankScore")
    }).pipe(
      Effect.provide(
        testLayer({
          contents: {
            ".pix/config.json": makeConfigJson(),
            [first.file]: first.text,
            [second.file]: second.text,
          },
          embedderLayer: nonZeroEmbedder,
        }),
      ),
      Effect.provideService(FetchHttpClient.Fetch, fetchReranker),
    )
  },
)

it.effect(
  "QueryProject prefers a chunk with all words of the query when the index knows them",
  () => {
    const word = makeChunk({ file: "word.ts", text: "parse header" })
    const meaning = makeChunk({
      id: "b2",
      idx: 1,
      file: "meaning.ts",
      text: "other words here",
    })
    const opposite = {
      ...makeEmbedding(),
      vector: makeEmbedding().vector.map((x, i) => (i ? x : -x)),
    }
    return Effect.gen(function* () {
      yield* indexFixture([word, meaning], [opposite, makeEmbedding()])
      const { results } = yield* (yield* QueryProject).queryProject("parse header", {
        noContent: true,
      })
      // Dense prefers the second file, which wins with the base weights.
      expect(results.map(({ file }) => file)).toEqual([word.file, meaning.file])
    }).pipe(
      Effect.provide(
        testLayer({
          contents: {
            ".pix/config.json": makeConfigJson(),
            [word.file]: word.text,
            [meaning.file]: meaning.text,
          },
          embedderLayer: nonZeroEmbedder,
        }),
      ),
    )
  },
)

const LOWER_TESTS = { lower: true, paths: [] }

it.effect("QueryProject picks the reranker shortlist after path weights", () => {
  const spec = makeChunk({ file: "src/parse.test.ts", text: "parse" })
  const source = makeChunk({ id: "b2", idx: 1, file: "src/parse.ts", text: "parse" })
  const fetchReranker: typeof fetch = () =>
    Promise.resolve(Response.json({ results: [{ index: 0, relevance_score: -2 }] }))
  return Effect.gen(function* () {
    yield* indexFixture([spec, source], [makeEmbedding(), makeEmbedding()])
    const { results } = yield* (yield* QueryProject).queryProject("parse", { noContent: true })
    expect(results).toMatchObject([{ file: source.file, rerankScore: -2 }, { file: spec.file }])
    expect(results[1]).not.toHaveProperty("rerankScore")
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfigJson({
            testFiles: LOWER_TESTS,
            reranker: { url: "http://127.0.0.1:8091", candidates: 1, managed: false },
          }),
          [spec.file]: spec.text,
          [source.file]: source.text,
        },
        embedderLayer: nonZeroEmbedder,
      }),
    ),
    Effect.provideService(FetchHttpClient.Fetch, fetchReranker),
  )
})

it.effect("QueryProject scores a single match, so it can be compared to other projects", () => {
  const chunk = makeChunk({ file: "only.ts", text: "hello" })
  return Effect.gen(function* () {
    yield* indexFixture([chunk], [makeEmbedding()])
    const { results } = yield* (yield* QueryProject).queryProject("hello", { noContent: true })
    expect(results).toMatchObject([{ file: chunk.file, rerankScore: 0.7 }])
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfigJson({
            reranker: { url: "http://127.0.0.1:8091", candidates: 20, managed: false },
          }),
          [chunk.file]: chunk.text,
        },
        embedderLayer: nonZeroEmbedder,
      }),
    ),
    Effect.provideService(FetchHttpClient.Fetch, async () =>
      Response.json({ results: [{ index: 0, relevance_score: 0.7 }] }),
    ),
  )
})

it.effect("QueryProject.queryProject returns hybrid-ranked results", () =>
  Effect.gen(function* () {
    yield* indexFixture(
      [
        makeChunk({
          id: "a1",
          idx: 0,
          text: "function handleRequest(req: Request): Response {",
          file: "src/handler.ts",
        }),
        makeChunk({
          id: "a2",
          idx: 1,
          text: "const x = 42",
          file: "src/other.ts",
        }),
      ],
      [makeEmbedding(0.1), makeEmbedding(0.1)],
    )

    const { results } = yield* (yield* QueryProject).queryProject("handleRequest", {
      topK: 5,
      noContent: true,
    })
    expect(results.length).toBeGreaterThan(0)
    expect(results[0].file).toBe("src/handler.ts")
    expect(results.every((result) => result.score >= 0 && result.score <= 1)).toBe(true)
  }).pipe(Effect.provide(hybridLayer), Effect.scoped),
)

it.effect("QueryProject groups results by file on request", () =>
  Effect.gen(function* () {
    // Five matching chunks in one file, listed before the only match in another file.
    const texts = [...Array.from({ length: 5 }, () => "parse request parse request"), "parse"]
    yield* indexFixture(
      texts.map((text, idx) =>
        makeChunk({
          id: `c${idx}`,
          idx,
          text,
          file: idx < 5 ? "src/parser.ts" : "src/other.ts",
          startLine: idx * 10 + 1,
          endLine: idx * 10 + 5,
        }),
      ),
      texts.map(() => makeEmbedding(0.1)),
    )
    const project = yield* QueryProject
    const query = (options: SearchOptions) =>
      Effect.map(
        project.queryProject("parse request", { noContent: true, ...options }),
        ({ results }) => results,
      )

    const chunks = yield* query({ topK: 2 })
    expect(chunks.map(({ file }) => file)).toEqual(["src/parser.ts", "src/parser.ts"])
    expect(chunks[0]).not.toHaveProperty("otherRanges")

    const files = yield* query({ topK: 2, groupByFile: true })
    expect(files.map(({ rank, file }) => [rank, file])).toEqual([
      [1, "src/parser.ts"],
      [2, "src/other.ts"],
    ])
    const [{ startLine, score, otherRanges }] = files
    expect({ startLine, score }).toEqual({
      startLine: chunks[0]?.startLine,
      score: chunks[0]?.score,
    })
    expect(otherRanges).toHaveLength(3)
    expect(otherRanges?.[0]).toEqual({
      startLine: chunks[1]?.startLine,
      endLine: chunks[1]?.endLine,
    })
    expect(files[1]).not.toHaveProperty("otherRanges")
  }).pipe(Effect.provide(hybridLayer), Effect.scoped),
)

it.effect("QueryProject includes Sparse with the promoted router", () =>
  Effect.gen(function* () {
    yield* indexFixture(
      [
        makeChunk({ id: "dense-first", file: "src/dense.ts", text: "unrelated alpha" }),
        makeChunk({ id: "sparse-first", idx: 1, file: "src/sparse.ts", text: "unrelated beta" }),
      ],
      [makeEmbedding(0.1), makeEmbedding(0.1)],
      [{ terms: [] }, { terms: [{ tokenId: 7, weight: 4 }] }],
      [{ tokenId: 7, weight: 2 }],
    )

    const { results } = yield* (yield* QueryProject).queryProject("concept", {
      topK: 2,
      noContent: true,
    })
    expect(results[0]?.file).toBe("src/sparse.ts")
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": makeConfigJson() },
        embedderLayer: nonZeroEmbedder,
        sparseEmbedderLayer: Layer.succeed(SparseEmbedder, {
          contract: SPARSE_CONTRACT,
          limits: {
            model: SPARSE_CONTRACT.model,
            maxInputTokens: 512,
          },
          countTokens: () => Effect.succeed(1),
          batch: (texts) => Effect.succeed(texts.map(() => ({ terms: [] }))),
          getDevice: Effect.succeed(undefined),
          loadIdf: Effect.succeed([{ tokenId: 7, weight: 2 }]),
          tokenizeQuery: () => Effect.succeed({ tokenIds: [7], contract: SPARSE_CONTRACT }),
        }),
      }),
    ),
    Effect.scoped,
  ),
)

it.effect("QueryProject.queryProject respects ignorePaths with hybrid search", () =>
  Effect.gen(function* () {
    yield* indexFixture(
      [
        makeChunk({ id: "a1", idx: 0, file: "src/keep.ts", text: "function handleRequest" }),
        makeChunk({
          id: "a2",
          idx: 1,
          file: "src/ignore.ts",
          text: "function handleRequest here too",
        }),
      ],
      [makeEmbedding(0.1), makeEmbedding(0.1)],
    )

    const { results } = yield* (yield* QueryProject).queryProject("handleRequest", {
      topK: 5,
      ignorePaths: ["**/ignore*"],
      noContent: true,
    })
    expect(results.length).toBe(1)
    expect(results[0].file).toBe("src/keep.ts")
  }).pipe(Effect.provide(hybridLayer), Effect.scoped),
)

it.effect("QueryProject.queryProject respects onlyPaths with hybrid search", () =>
  Effect.gen(function* () {
    yield* indexFixture(
      [
        makeChunk({ id: "a1", idx: 0, file: "src/keep.ts", text: "function handleRequest" }),
        makeChunk({
          id: "a2",
          idx: 1,
          file: "lib/other.ts",
          text: "function handleRequest here too",
        }),
      ],
      [makeEmbedding(0.1), makeEmbedding(0.1)],
    )

    const { results } = yield* (yield* QueryProject).queryProject("handleRequest", {
      topK: 5,
      onlyPaths: ["src/**"],
      noContent: true,
    })
    expect(results.length).toBe(1)
    expect(results[0].file).toBe("src/keep.ts")
  }).pipe(Effect.provide(hybridLayer), Effect.scoped),
)

it.effect(
  "QueryProject.queryProject fails with ModelMismatchError when config model differs from index",
  () =>
    Effect.gen(function* () {
      yield* indexFixture(
        [makeChunk({ id: "a1", idx: 0, text: "function handleRequest", file: "src/handler.ts" })],
        [makeEmbedding(0.1)],
      )

      yield* (yield* ConfigStore).writeConfig({
        ...DEFAULT_CONFIG,
        embedder: { ...DEFAULT_CONFIG.embedder, model: "bekko-a25m" },
      })

      const exit = yield* Effect.exit(
        (yield* QueryProject).queryProject("handleRequest", { topK: 5, noContent: true }),
      )

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) {
        const failure = Cause.findErrorOption(exit.cause)
        expect(failure._tag).toBe("Some")
        if (failure._tag === "Some") {
          expect(failure.value).toBeInstanceOf(ModelMismatchError)
        }
      }
    }).pipe(
      Effect.provide(
        testLayer({
          embedderLayer: nonZeroEmbedder,
          contents: { ".pix/config.json": makeConfigJson() },
        }),
      ),
      Effect.scoped,
    ),
)

it.effect("QueryProject applies the path weights configured at query time", () =>
  Effect.gen(function* () {
    yield* indexFixture(
      [
        makeChunk({ id: "a1", idx: 0, file: "src/parse.test.ts", text: "parse request" }),
        makeChunk({ id: "a2", idx: 1, file: "src/parse.ts", text: "parse request" }),
      ],
      [makeEmbedding(0.1), makeEmbedding(0.1)],
    )
    const project = yield* QueryProject
    const store = yield* ConfigStore
    const query = (options: SearchOptions = {}) =>
      Effect.map(
        project.queryProject("parse request", { noContent: true, ...options }),
        ({ results }) => results.map(({ file }) => file),
      )

    expect(yield* query()).toEqual(["src/parse.ts", "src/parse.test.ts"])
    expect(yield* query({ topK: 1 })).toEqual(["src/parse.ts"])
    expect(yield* query({ topK: 1, onlyPaths: ["*.test.ts"] })).toEqual(["src/parse.test.ts"])

    yield* store.writeConfig({ ...DEFAULT_CONFIG, testFiles: { lower: false, paths: [] } })
    expect(yield* query()).toEqual(["src/parse.test.ts", "src/parse.ts"])
  }).pipe(Effect.provide(hybridLayer), Effect.scoped),
)

it.effect("QueryProject names the declaration of which a result is only a part", () => {
  const partOf = (file: string, source: string, text: string) => {
    const startOffset = source.indexOf(text)
    const startLine = source.slice(0, startOffset).split("\n").length
    return makeChunk({
      id: file,
      file,
      text,
      startOffset,
      endOffset: startOffset + text.length,
      startLine,
      endLine: startLine + text.split("\n").length - 1,
    })
  }
  const code = `const parse = () => {\n  parse(1)\n  parse(2)\n}\n`
  const part = "parse(1)\n  parse(2)"
  const sources = { "part.ts": code, "whole.ts": code, "notes.txt": code }
  const chunks = [
    partOf("part.ts", code, part),
    partOf("whole.ts", code, code.trimEnd()),
    partOf("notes.txt", code, part),
    // These files changed or disappeared after they were indexed.
    partOf("changed.ts", code, part),
    partOf("deleted.ts", code, part),
  ].map((chunk, idx) => ({ ...chunk, idx }))
  return Effect.gen(function* () {
    yield* indexFixture(
      chunks,
      chunks.map(() => makeEmbedding()),
    )
    const project = yield* QueryProject
    const query = (options: SearchOptions) =>
      Effect.map(project.queryProject("parse", options), ({ results }) =>
        results.flatMap(({ file, within }) => (within ? [{ file, within }] : [])),
      )
    const expected = [{ file: "part.ts", within: { name: "parse", startLine: 1, endLine: 4 } }]
    expect(yield* query({ noContent: true })).toEqual(expected)
    expect(yield* query({ noContent: true, groupByFile: true })).toEqual(expected)
    expect(yield* query({ onlyPaths: Object.keys(sources) })).toEqual(expected)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: {
          ".pix/config.json": makeConfigJson(),
          ...sources,
          "changed.ts": `// New line\n${code}`,
        },
        embedderLayer: nonZeroEmbedder,
      }),
    ),
  )
})

it.effect("QueryProject prefers the file whose start is closer to the query", () => {
  const chunks = ["a.ts", "b.ts", "c.ts"].map((file, idx) =>
    makeChunk({ id: file, idx, file, text: "same text" }),
  )
  const { vector: other } = makeEmbedding()
  other.fill(0, 0, 160)
  const embeddings = chunks.map(() => makeEmbedding())
  return Effect.gen(function* () {
    yield* indexFixture(chunks, embeddings, undefined, undefined, [
      { file: "a.ts", contentHash: "a", vector: other },
      { file: "c.ts", contentHash: "c", vector: makeEmbedding().vector },
    ])
    const search = (options: SearchOptions) =>
      Effect.flatMap(QueryProject, ({ queryProject }) =>
        queryProject("same text", { noContent: true, ...options }),
      ).pipe(Effect.map(({ results }) => results))
    const results = yield* search({})
    expect(results.map(({ file }) => file)).toEqual(["c.ts", "a.ts", "b.ts"])
    expect(results[0]!.channels.fileStart).toBeCloseTo(1)
    expect(results[2]!.channels).not.toHaveProperty("fileStart")
    expect(results.every(({ score }) => score > 0 && score <= 1)).toBe(true)
    const filtered = yield* search({ ignorePaths: ["c.ts"] })
    expect(filtered.map(({ file }) => file)).toEqual(["a.ts", "b.ts"])
  }).pipe(Effect.provide(hybridLayer), Effect.scoped)
})
