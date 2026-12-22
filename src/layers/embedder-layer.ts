import { NodeServices } from "@effect/platform-node"
import { Context, Effect, Layer, Ref } from "effect"

import { DEFAULT_CONFIG, denseSettingsIdentity } from "../domain/config.js"
import type { ChannelDevice } from "../domain/device.js"
import { managesDense } from "../domain/llama-models.js"
import { ConfigStore, Embedder } from "../domain/ports.js"
import { makeRestartable } from "../lib/restartable.js"
import { ConfigStoreLive } from "../services/config-store.js"
import { acquireLlama } from "../services/model-server.js"

/** Dense embedder that starts its server, or checks an external one, with the first request. */
export const EmbedderLayer = Layer.effect(
  Embedder,
  Effect.gen(function* () {
    const { embedder } = yield* (yield* ConfigStore).readConfig.pipe(
      Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
    )
    const server = embedder.llamaServer
    const activeDevice = yield* Ref.make<ChannelDevice | undefined>(undefined)
    const backend = yield* makeRestartable(
      Effect.gen(function* () {
        const { llamaEmbedderLayer } = yield* Effect.promise(
          () => import("../services/llama-embedder.js"),
        )
        const runtime = managesDense(embedder.model, server)
          ? yield* acquireLlama(embedder.model, embedder.device === "cpu")
          : undefined
        const layer = llamaEmbedderLayer(
          embedder,
          { ...server, url: runtime?.url ?? server.url },
          true,
          runtime?.apiKey,
          runtime?.device,
        )
        const context = yield* Layer.build(layer)
        const loaded = Context.get(context, Embedder)
        yield* Ref.set(activeDevice, yield* loaded.getDevice)
        return loaded
      }),
    )
    return {
      settingsIdentity: denseSettingsIdentity(embedder),
      limits: { model: embedder.model, maxInputTokens: server.maxInputTokens },
      prepare: Effect.asVoid(backend.get),
      countTokens: (input) => backend.use((loaded) => loaded.countTokens(input)),
      embed: (input) => backend.use((loaded) => loaded.embed(input)),
      batch: (input) => backend.use((loaded) => loaded.batch(input)),
      getDevice: Ref.get(activeDevice),
    }
  }),
).pipe(Layer.provide(ConfigStoreLive), Layer.provide(NodeServices.layer))
