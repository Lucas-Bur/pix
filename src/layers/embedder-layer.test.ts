import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { FetchHttpClient } from "effect/http"
import { vi } from "vitest"

import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { Embedder } from "../domain/ports.js"
import { EmbedderLayer } from "./embedder-layer.js"

vi.mock("../services/config-store.js", async () => {
  const { Effect, Layer } = await import("effect")
  const { DEFAULT_CONFIG } = await import("../domain/config.js")
  const { ConfigStore } = await import("../domain/ports.js")
  return {
    ConfigStoreLive: Layer.succeed(ConfigStore, {
      readConfig: Effect.succeed({
        ...DEFAULT_CONFIG,
        embedder: {
          ...DEFAULT_CONFIG.embedder,
          model: "external-model",
          llamaServer: {
            url: "http://127.0.0.1:8137",
            artifact: "model-q8",
            dimensions: 2,
            maxInputTokens: 32,
            managed: false,
          },
        },
      }),
      configExists: Effect.succeed(true),
      healConfig: Effect.die("unexpected heal"),
      writeConfig: () => Effect.die("unexpected write"),
    }),
  }
})

it.effect("uses a single lazy backend for an externally configured Dense model", () => {
  let probes = 0
  const fetchServer: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    expect(url.port).toBe("8137")
    if (url.pathname === "/v1/models") {
      probes++
      return Response.json({ data: [{ id: "external-model" }] })
    }
    if (url.pathname === "/tokenize") return Response.json({ tokens: [1, 2] })
    return Response.json({
      object: "list",
      data: [{ object: "embedding", embedding: [1, 0], index: 0 }],
      model: "external-model",
      usage: { prompt_tokens: 2, total_tokens: 2 },
    })
  }
  return Effect.gen(function* () {
    const embedder = yield* Embedder
    expect(embedder.limits.maxInputTokens).toBe(32)
    expect(probes).toBe(0)
    expect(yield* embedder.getDevice).toBeUndefined()
    yield* embedder.prepare ?? Effect.void
    expect(yield* embedder.countTokens("sample")).toBe(2)
    expect((yield* embedder.embed("sample")).dims).toBe(2)
    expect(yield* embedder.batch(["sample"], 1)).toHaveLength(1)
    expect(yield* embedder.getDevice).toEqual({ device: "external", fallbacks: [] })
    const bound = yield* embedder.createForDevice({
      device: "cpu",
      model: "external-model",
      dtype: "q8",
      dims: 2,
    })
    expect(yield* bound.batch(["sample"])).toHaveLength(1)
    expect(probes).toBe(1)
  }).pipe(
    Effect.provide(EmbedderLayer),
    Effect.provideService(FetchHttpClient.Fetch, fetchServer),
    Effect.provide(silentDisplay().layer),
  )
})
