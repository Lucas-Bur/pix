import { expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { FetchHttpClient } from "effect/http"

import { DEFAULT_CONFIG, type Config } from "../domain/config.js"
import { Embedder } from "../domain/ports.js"
import { llamaEmbedderLayer } from "./llama-embedder.js"

const config = {
  ...DEFAULT_CONFIG.embedder,
  model: "test-model",
  batchSize: 2,
  llamaServer: {
    url: "http://127.0.0.1:8080",
    artifact: "test-model-q8",
    dimensions: 2,
    maxInputTokens: 4,
    queryPrefix: "query: ",
  },
} satisfies Config["embedder"]

it.effect(
  "llama.cpp embeds documents in input order and applies the instruction to queries",
  () => {
    const fetchServer: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      switch (new URL(request.url).pathname) {
        case "/v1/models":
          return Response.json({ data: [{ id: "test-model" }] })
        case "/tokenize":
          return Response.json({ tokens: [1, 2, 3] })
        case "/v1/embeddings": {
          const body = Schema.decodeUnknownSync(
            Schema.Struct({
              input: Schema.Array(Schema.Literals(["doc A", "doc B", "query: needle"])),
            }),
          )(await request.json())
          const vectors = { "doc A": [1, 0], "doc B": [0, 1], "query: needle": [0.5, 0.5] }
          return Response.json({
            object: "list",
            model: "test-model",
            usage: { prompt_tokens: 3, total_tokens: 3 },
            data: body.input
              .map((text: keyof typeof vectors, index: number) => ({
                object: "embedding",
                embedding: vectors[text],
                index,
              }))
              .reverse(),
          })
        }
        default:
          return new Response(null, { status: 404 })
      }
    }
    return Effect.gen(function* () {
      const embedder = yield* Embedder
      const documents = yield* embedder.batch(["doc A", "doc B"])
      expect(documents.map(({ vector }) => [...vector])).toEqual([
        [1, 0],
        [0, 1],
      ])
      expect([...(yield* embedder.embed("needle")).vector]).toEqual([0.5, 0.5])
    }).pipe(
      Effect.provide(llamaEmbedderLayer(config, config.llamaServer)),
      Effect.provideService(FetchHttpClient.Fetch, fetchServer),
    )
  },
)

it.effect(
  "llama.cpp rejects an overlong input including its query instruction before embedding",
  () => {
    const fetchServer: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      if (new URL(request.url).pathname === "/v1/models") {
        return Response.json({ data: [{ id: "test-model" }] })
      }
      expect(new URL(request.url).pathname).toBe("/tokenize")
      expect(await request.json()).toMatchObject({
        content: "query: long text",
        add_special: true,
        parse_special: true,
      })
      return Response.json({ tokens: [1, 2, 3, 4, 5] })
    }
    return Effect.gen(function* () {
      const embedder = yield* Embedder
      const error = yield* Effect.flip(embedder.embed("long text"))
      expect(error).toMatchObject({ _tag: "TokenLimitError", actualTokens: 5, limit: 4 })
    }).pipe(
      Effect.provide(llamaEmbedderLayer(config, config.llamaServer)),
      Effect.provideService(FetchHttpClient.Fetch, fetchServer),
    )
  },
)

it.effect("llama.cpp preflight rejects a server using the alias with incompatible weights", () => {
  const fetchServer: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    switch (new URL(request.url).pathname) {
      case "/v1/models":
        return Response.json({ data: [{ id: "test-model" }] })
      case "/tokenize":
        return Response.json({ tokens: [1, 2, 3] })
      case "/v1/embeddings":
        return Response.json({
          object: "list",
          model: "test-model",
          usage: { prompt_tokens: 3, total_tokens: 3 },
          data: [{ object: "embedding", embedding: [1, 0, 0], index: 0 }],
        })
      default:
        return new Response(null, { status: 404 })
    }
  }
  return Embedder.pipe(
    Effect.provide(llamaEmbedderLayer(config, config.llamaServer, true)),
    Effect.provideService(FetchHttpClient.Fetch, fetchServer),
    Effect.flip,
    Effect.map((error) => {
      expect(error).toMatchObject({
        _tag: "ModelLoadError",
        message: expect.stringContaining("received 3 dimensions"),
      })
    }),
  )
})

it.effect("llama.cpp gets valid text when a cut has split an emoji", () => {
  const sent: string[] = []
  const fetchServer: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const { pathname } = new URL(request.url)
    if (pathname === "/v1/models") return Response.json({ data: [{ id: "test-model" }] })
    sent.push(await request.text())
    return pathname === "/tokenize"
      ? Response.json({ tokens: [1] })
      : Response.json({
          object: "list",
          model: "test-model",
          usage: { prompt_tokens: 1, total_tokens: 1 },
          data: [{ object: "embedding", embedding: [1, 0], index: 0 }],
        })
  }
  return Effect.gen(function* () {
    const embedder = yield* Embedder
    yield* embedder.batch(["a🎉".slice(0, 2)])
    expect(sent).toHaveLength(2)
    // JSON writes half of an emoji as an escape like \ud83c.
    for (const body of sent) expect(body).toContain('"a\uFFFD"')
  }).pipe(
    Effect.provide(llamaEmbedderLayer(config, config.llamaServer)),
    Effect.provideService(FetchHttpClient.Fetch, fetchServer),
  )
})
