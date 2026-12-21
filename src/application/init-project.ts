import { Context, Effect, Layer } from "effect"

import { DEFAULT_CONFIG } from "../domain/config.js"
import type { Config } from "../domain/config.js"
import { ConfigError } from "../domain/errors.js"
import type { AllConfigErrors, DiskFullError } from "../domain/errors.js"
import { MODEL_REGISTRY } from "../domain/models.js"
import { ConfigStore } from "../domain/ports.js"

/** Result of initializing a project. */
interface InitResult {
  readonly success: true
  readonly config: Config
  readonly created?: boolean
}

/**
 * Use case: initialize a pix project by writing config. Depends on ConfigStore via Effect tag.
 * Accepts optional model override; falls back to DEFAULT_CONFIG.embedder.model.
 */
export class InitProject extends Context.Service<
  InitProject,
  {
    readonly init: (
      model?: string,
    ) => Effect.Effect<InitResult, AllConfigErrors | ConfigError | DiskFullError>
  }
>()("InitProject") {}

const make = Effect.gen(function* () {
  const store = yield* ConfigStore

  const init = (
    model?: string,
  ): Effect.Effect<InitResult, AllConfigErrors | ConfigError | DiskFullError> =>
    Effect.gen(function* () {
      const current = yield* store.readConfig.pipe(
        Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(undefined)),
      )
      if (current && !model) return { success: true, config: current, created: false }
      const base = current ?? DEFAULT_CONFIG
      const config =
        model && (base.embedder.model !== model || base.embedder.llamaServer)
          ? {
              ...base,
              embedder: {
                ...DEFAULT_CONFIG.embedder,
                model,
                dtype: MODEL_REGISTRY[model]?.defaultDtype ?? DEFAULT_CONFIG.embedder.dtype,
              },
            }
          : base
      yield* store.writeConfig(config)
      return { success: true, config, created: !current }
    })

  return { init } as const
})

export const InitProjectLive = Layer.effect(InitProject, make)
