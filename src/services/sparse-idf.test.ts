import { createHash } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { afterEach, beforeEach, vi } from "vitest"

import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { SPARSE_ENCODERS } from "../domain/config.js"
import { SparseEmbedder } from "../domain/ports.js"
import { SparseEmbedderLive } from "./sparse-embedder.js"

const fake = vi.hoisted(() => ({ offline: false, llamaServers: 0 }))

vi.mock("@huggingface/transformers", () => ({
  AutoConfig: { from_pretrained: async () => ({}) },
  AutoModelForMaskedLM: {
    from_pretrained: async (_model: string, { device }: { device: string }) => {
      if (device !== "cpu") throw new Error(`${device} is broken`)
      return {
        forward: async () => ({
          logits: { dims: [1, 1, 2], type: "float32", data: new Float32Array([0, 1]) },
        }),
      }
    },
  },
  AutoTokenizer: {
    from_pretrained: async () => {
      if (fake.offline) throw new Error("offline")
      return Object.assign(() => ({ input_ids: [1], attention_mask: { data: [1] } }), {
        all_special_ids: [0],
        get_vocab: () =>
          new Map([
            ["special", 0],
            ["source", 5],
            ["negative", 6],
            ["missing", 7],
          ]),
      })
    },
  },
  env: {},
}))

vi.mock("./llama-sparse-encoder.js", () => ({
  startLlamaSparseEncoder: () =>
    Effect.sync(() => {
      fake.llamaServers++
      return { encode: () => Effect.succeed([]), device: { device: "cuda", fallbacks: [] } }
    }),
}))

const idf = JSON.stringify({ special: 10, source: 2, negative: -1 })
const idfContentHash = createHash("sha256").update(idf).digest("hex")
const embedderWith = (sparseEmbedder: object) =>
  SparseEmbedderLive.pipe(
    Layer.provide(memoryFsLayer({ ".pix/config.json": makeConfigJson({ sparseEmbedder }) })),
  )

let directory = ""
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "pix-sparse-"))
  vi.stubEnv("PIX_MODEL_DIR", directory)
  Object.assign(fake, { offline: false, llamaServers: 0 })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(directory, { recursive: true, force: true })
})

const loadIdf = Effect.flatMap(SparseEmbedder, (embedder) => embedder.loadIdf)

it.effect("persists verified Sparse term weights for an offline restart", () =>
  Effect.gen(function* () {
    const download = vi.fn(async () => new Response(idf))
    vi.stubGlobal("fetch", download)
    const first = yield* loadIdf.pipe(Effect.provide(embedderWith({ idfContentHash })))
    expect(first).toEqual([{ tokenId: 5, weight: 2 }])

    const restored = yield* loadIdf.pipe(Effect.provide(embedderWith({ idfContentHash })))
    expect(restored).toEqual(first)
    expect(download).toHaveBeenCalledOnce()
  }),
)

it.effect("loads the tokenizer again after a failed attempt", () =>
  Effect.gen(function* () {
    const { countTokens } = yield* SparseEmbedder
    fake.offline = true
    expect((yield* Effect.flip(countTokens("text"))).message).toContain("offline")
    fake.offline = false
    expect(yield* countTokens("text")).toBe(1)
  }).pipe(Effect.provide(embedderWith({}))),
)

it.effect("falls back to the CPU when the configured device does not work", () =>
  Effect.gen(function* () {
    const { batch, getDevice } = yield* SparseEmbedder
    yield* batch(["text"])
    expect(yield* getDevice).toMatchObject({ device: "cpu", fallbacks: [{ device: "webgpu" }] })
  }).pipe(Effect.provide(embedderWith({ device: "webgpu" }))),
)

it.effect("shares one llama-server between all batch sizes", () =>
  Effect.gen(function* () {
    const { createForDevice } = yield* SparseEmbedder
    for (const batchSize of [1, 2, 4]) {
      const bound = yield* createForDevice({ device: "cpu", batchSize })
      yield* bound.batch(["text"])
    }
    expect(fake.llamaServers).toBe(1)
  }).pipe(Effect.provide(embedderWith(SPARSE_ENCODERS["llama.cpp"]))),
)
