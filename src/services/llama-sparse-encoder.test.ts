import { expect, it } from "@effect/vitest"
import { Effect, Redacted, Schema } from "effect"
import { afterEach, vi } from "vitest"

import { startLlamaSparseEncoder } from "./llama-sparse-encoder.js"

vi.mock("node:fs/promises", () => ({ readFile: async () => new Uint8Array() }))
vi.mock("../lib/sparse/masked-lm-gguf.js", () => ({
  readSafetensors: () => (name: string) => ({
    data:
      name === "cls.predictions.bias"
        ? new Float32Array(4)
        : new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
  }),
}))
vi.mock("./managed-llama.js", () => ({
  startManagedLlama: () =>
    Effect.succeed({
      url: "http://127.0.0.1:8099",
      apiKey: Redacted.make("secret"),
      device: { device: "cuda", fallbacks: [] },
      source: "model.safetensors",
    }),
}))

/** Token ID 0 stands for the special tokens around the letters. */
const tokenIds = new Map([
  ["a b", [0, 1, 2, 0]],
  ["c", [0, 3, 0]],
])
const tokenizer = {
  tokenize: (text: string) => tokenIds.get(text) ?? [],
  specialTokenIds: new Set([0]),
}
const Body = Schema.fromJsonString(
  Schema.Struct({ content: Schema.Tuple([Schema.Array(Schema.Int)]) }),
)

afterEach(() => vi.unstubAllGlobals())

const serve = (state: readonly number[]) => {
  const authorizations = new Set<string | null>()
  const serverFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    authorizations.add(request.headers.get("authorization"))
    const { content } = Schema.decodeUnknownSync(Body)(await request.text())
    return Response.json([{ index: 0, embedding: content[0].map(() => state) }])
  }
  vi.stubGlobal("fetch", serverFetch)
  return authorizations
}

it.effect("sends token IDs and weighs each document by its own tokens", () =>
  Effect.gen(function* () {
    const authorizations = serve([1, 2])
    const { encode, device } = yield* startLlamaSparseEncoder("model", tokenizer, false)
    expect(device).toEqual({ device: "cuda", fallbacks: [] })
    expect(yield* encode(["a b", "c"])).toEqual([
      {
        terms: [
          { tokenId: 1, weight: Math.log1p(1) },
          { tokenId: 2, weight: Math.log1p(2) },
        ],
      },
      { terms: [{ tokenId: 3, weight: Math.log1p(3) }] },
    ])
    expect(authorizations).toEqual(new Set(["Bearer secret"]))
  }).pipe(Effect.scoped),
)

it.effect("fails when the server returns states of another width", () =>
  Effect.gen(function* () {
    serve([1, 2, 3])
    const { encode } = yield* startLlamaSparseEncoder("model", tokenizer, false)
    const error = yield* Effect.flip(encode(["c"]))
    expect(error._tag).toBe("InferenceError")
  }).pipe(Effect.scoped),
)
