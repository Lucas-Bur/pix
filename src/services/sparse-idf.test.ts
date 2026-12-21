import { createHash } from "node:crypto"

import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { FetchHttpClient } from "effect/http"
import { vi } from "vitest"

import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { SparseEmbedder } from "../domain/ports.js"
import { SparseEmbedderLive } from "./sparse-embedder.js"

vi.mock("@huggingface/transformers", () => ({
  AutoConfig: {},
  AutoModelForMaskedLM: {},
  AutoTokenizer: {
    from_pretrained: async () => ({
      all_special_ids: [0],
      get_vocab: () =>
        new Map([
          ["special", 0],
          ["source", 5],
          ["negative", 6],
          ["missing", 7],
        ]),
    }),
  },
  env: {},
}))

const idf = JSON.stringify({ special: 10, source: 2, negative: -1 })
const files = memoryFsLayer({
  ".pix/config.json": makeConfigJson({
    sparseEmbedder: { idfContentHash: createHash("sha256").update(idf).digest("hex") },
  }),
})

it.effect("persists verified Sparse term weights for an offline restart", () =>
  Effect.gen(function* () {
    const download = vi.fn(async () => new Response(idf))
    const first = yield* Effect.flatMap(SparseEmbedder, (embedder) => embedder.loadIdf).pipe(
      Effect.provide(SparseEmbedderLive),
      Effect.provideService(FetchHttpClient.Fetch, download),
    )
    expect(first).toEqual([{ tokenId: 5, weight: 2 }])
    expect(download).toHaveBeenCalledOnce()

    const offline = vi.fn(async () => {
      throw new Error("offline")
    })
    const restored = yield* Effect.flatMap(SparseEmbedder, (embedder) => embedder.loadIdf).pipe(
      Effect.provide(SparseEmbedderLive),
      Effect.provideService(FetchHttpClient.Fetch, offline),
    )
    expect(restored).toEqual(first)
    expect(offline).not.toHaveBeenCalled()
  }).pipe(Effect.provide(files)),
)
