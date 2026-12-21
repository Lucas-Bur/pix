import { Effect } from "effect"

import { denseSettingsIdentity, type Config } from "../../domain/config.js"
import type { EmbeddingDtype } from "../../domain/dtype.js"
import { ModelLoadError } from "../../domain/errors.js"
import { MODEL_REGISTRY } from "../../domain/models.js"

/** Resolved embedder model + dtype + dims, as a value object (not an Effect). */
export interface ResolvedEmbedderConfig {
  readonly model: string
  readonly dtype: EmbeddingDtype
  readonly dims: number
}

/** Resolve the Dense output contract from a single snapshot of the project configuration. */
export const resolveEmbedderConfig = (
  config: Config["embedder"],
): Effect.Effect<ResolvedEmbedderConfig, ModelLoadError> =>
  Effect.gen(function* () {
    const { model, dtype } = config
    if (config.llamaServer) {
      return { model, dtype, dims: config.llamaServer.dimensions }
    }
    const modelInfo = MODEL_REGISTRY[model]
    if (!modelInfo) {
      return yield* new ModelLoadError({
        message: `Unknown embedding model "${model}"`,
        model,
      })
    }
    return { model, dtype, dims: modelInfo.dims }
  })

/** Reject an in-process request if it would use a stale Dense runtime. */
export const checkDenseSettings = (config: Config["embedder"], loaded: string | undefined) =>
  loaded === undefined || loaded === denseSettingsIdentity(config)
    ? Effect.void
    : Effect.fail(
        new ModelLoadError({
          message:
            "Dense settings changed. Restart the pix MCP process to load the configured embedder.",
          model: config.model,
        }),
      )
