import { access, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber, Layer } from "effect"
import { afterEach, beforeEach, vi } from "vitest"

import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { SparseEmbedder } from "../domain/ports.js"
import { SPARSE_MAX_INPUT_TOKENS } from "../domain/sparse.js"
import { SparseEmbedderLive } from "./sparse-embedder.js"

const special = (id: number, content: string) => ({
  id,
  content,
  single_word: false,
  lstrip: false,
  rstrip: false,
  normalized: false,
  special: true,
})
const files: Record<string, string> = {
  "tokenizer.json": JSON.stringify({
    added_tokens: [special(0, "[UNK]"), special(1, "[CLS]"), special(2, "[SEP]")],
    normalizer: { type: "BertNormalizer", lowercase: true },
    pre_tokenizer: { type: "BertPreTokenizer" },
    post_processor: {
      type: "TemplateProcessing",
      single: [
        { SpecialToken: { id: "[CLS]", type_id: 0 } },
        { Sequence: { id: "A", type_id: 0 } },
        { SpecialToken: { id: "[SEP]", type_id: 0 } },
      ],
      pair: [],
      special_tokens: {
        "[CLS]": { id: "[CLS]", ids: [1], tokens: ["[CLS]"] },
        "[SEP]": { id: "[SEP]", ids: [2], tokens: ["[SEP]"] },
      },
    },
    decoder: null,
    model: {
      type: "WordPiece",
      unk_token: "[UNK]",
      continuing_subword_prefix: "##",
      max_input_chars_per_word: 100,
      vocab: { "[UNK]": 0, "[CLS]": 1, "[SEP]": 2, query: 7, source: 5, late: 6 },
    },
  }),
  "idf.json": JSON.stringify({ "[CLS]": 9, query: 3, source: 2, late: -1 }),
}

// The hashes are those of the real files, so the small ones above stand in below that check.
const fake = vi.hoisted(() => ({ offline: false, starts: 0, onCheck: (): void => {} }))
vi.mock("../lib/pinned-file.js", () => ({
  verifyFile: async (path: string, _hash: string, signal: AbortSignal) => {
    fake.onCheck()
    const { readFile } = await import("node:fs/promises")
    const content = await readFile(path, "utf8")
    signal.throwIfAborted()
    if (content === "damaged") throw new Error("Unexpected SHA-256")
  },
  ensurePinnedFile: async (path: string, url: string) => {
    const { access, writeFile } = await import("node:fs/promises")
    if (
      await access(path).then(
        () => true,
        () => false,
      )
    )
      return
    if (fake.offline) throw new Error("offline")
    await writeFile(path, files[url.split("/").at(-1)!]!)
  },
}))
vi.mock("./llama-sparse-encoder.js", () => ({
  startLlamaSparseEncoder: () =>
    Effect.sync(() => {
      fake.starts++
      return {
        encode: (texts: readonly string[]) => Effect.succeed(texts.map(() => ({ terms: [] }))),
        device: { device: "cuda", fallbacks: [] },
      }
    }),
}))

const layer = () => SparseEmbedderLive.pipe(Layer.provide(memoryFsLayer({})))

let directory = ""
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "pix-sparse-"))
  vi.stubEnv("PIX_MODEL_DIR", directory)
  Object.assign(fake, { offline: false, starts: 0, onCheck: () => {} })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

it.effect("counts special tokens but leaves them out of queries", () =>
  Effect.gen(function* () {
    const { countTokens, tokenizeQuery, contract } = yield* SparseEmbedder
    expect(yield* countTokens("Source query query")).toBe(5)
    expect(yield* tokenizeQuery("Source query query")).toEqual({ tokenIds: [5, 7], contract })
    // The model reads 512 tokens, and two of them are special.
    const long = "query ".repeat(SPARSE_MAX_INPUT_TOKENS - 2)
    expect((yield* tokenizeQuery(`${long} source`)).tokenIds).toEqual([7])
  }).pipe(Effect.provide(layer())),
)

it.effect("keeps positive weights of ordinary tokens", () =>
  Effect.gen(function* () {
    expect(yield* (yield* SparseEmbedder).loadIdf).toEqual([
      { tokenId: 5, weight: 2 },
      { tokenId: 7, weight: 3 },
    ])
  }).pipe(Effect.provide(layer())),
)

it.effect("downloads a damaged tokenizer again and recovers from a failed download", () =>
  Effect.gen(function* () {
    const { countTokens } = yield* SparseEmbedder
    const name = "sparse-91f1def9b939-tokenizer.json"
    yield* Effect.promise(() => writeFile(join(directory, name), "damaged"))
    fake.offline = true
    expect((yield* Effect.flip(countTokens("query"))).message).toBe(
      "Failed to load the Sparse tokenizer: offline",
    )
    fake.offline = false
    expect(yield* countTokens("query")).toBe(3)
  }).pipe(Effect.provide(layer())),
)

it.effect("keeps a valid tokenizer when the check is interrupted", () =>
  Effect.gen(function* () {
    const { countTokens } = yield* SparseEmbedder
    yield* countTokens("query")
    const file = join(directory, "sparse-91f1def9b939-tokenizer.json")
    const fiber = yield* Effect.scoped(
      Effect.gen(function* () {
        const { countTokens: count } = yield* SparseEmbedder
        const started = yield* Deferred.make<void>()
        fake.onCheck = () => Effect.runSync(Deferred.succeed(started, undefined))
        const running = yield* Effect.forkChild(count("query"))
        yield* Deferred.await(started)
        yield* Fiber.interrupt(running)
        return running
      }).pipe(Effect.provide(layer(), { local: true })),
    )
    expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true)
    yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 50)))
    yield* Effect.promise(() => access(file))
  }).pipe(Effect.provide(layer())),
)

it.effect("starts one server with the first documents and rejects long ones before", () =>
  Effect.gen(function* () {
    const { batch, getDevice } = yield* SparseEmbedder
    const error = yield* Effect.flip(batch(["query ".repeat(SPARSE_MAX_INPUT_TOKENS)]))
    expect(error).toMatchObject({ _tag: "TokenLimitError", actualTokens: 514 })
    expect(yield* batch([])).toEqual([])
    expect(fake.starts).toBe(0)
    expect(yield* getDevice).toBeUndefined()
    expect(yield* batch(["query"])).toHaveLength(1)
    yield* batch(["source"])
    expect(fake.starts).toBe(1)
    expect(yield* getDevice).toMatchObject({ device: "cuda" })
  }).pipe(Effect.provide(layer())),
)
