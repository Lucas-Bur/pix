import { NodeServices } from "@effect/platform-node"
import { Context, Effect, Layer, Ref } from "effect"

import { DEFAULT_CONFIG, denseSettingsIdentity } from "../domain/config.js"
import type { ChannelDevice } from "../domain/device.js"
import { managesDense } from "../domain/llama-models.js"
import { ConfigStore, Embedder } from "../domain/ports.js"
import { makeRestartable } from "../lib/restartable.js"
import { ConfigStoreLive } from "../services/config-store.js"
import { OnnxEmbedderLive } from "../services/embedder.js"
import { acquireLlama } from "../services/model-server.js"

/**
 * Layer for commands that need the Embedder (query, bench). Provides: Embedder, DeviceDetection,
 * ConfigStore, ModelRegistry, FileSystem (via NodeServices)
 */
export const EmbedderLayer = Layer.unwrap(
  Effect.gen(function* () {
    const configStore = yield* ConfigStore
    const config = yield* configStore.readConfig.pipe(
      Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
    )
    const server = config.embedder.llamaServer
    if (!server) return OnnxEmbedderLive
    const { embedder } = config
    return Layer.effect(
      Embedder,
      Effect.gen(function* () {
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
          limits: {
            model: embedder.model,
            hardTokenLimit: server.maxInputTokens,
            maxInputTokens: server.maxInputTokens,
          },
          prepare: Effect.asVoid(backend.get),
          countTokens: (input) => backend.use((loaded) => loaded.countTokens(input)),
          embed: (input) => backend.use((loaded) => loaded.embed(input)),
          batch: (input, limit) => backend.use((loaded) => loaded.batch(input, limit)),
          createForDevice: (options) =>
            Effect.flatMap(backend.get, (loaded) => loaded.createForDevice(options)),
          getDevice: Ref.get(activeDevice),
        }
      }),
    )
  }),
).pipe(Layer.provide(ConfigStoreLive), Layer.provide(NodeServices.layer))
