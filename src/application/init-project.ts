import { Context, Effect, Layer } from "effect"

import { DEFAULT_CONFIG } from "../domain/config.js"
import type { Config } from "../domain/config.js"
import type { AllConfigErrors, DiskFullError } from "../domain/errors.js"
import { ConfigStore } from "../domain/ports.js"

/** Result of initializing a project. */
interface InitResult {
  readonly success: true
  readonly config: Config
  readonly created: boolean
}

/** Use case: write the default config of a project that has none. */
export class InitProject extends Context.Service<
  InitProject,
  { readonly init: Effect.Effect<InitResult, AllConfigErrors | DiskFullError> }
>()("InitProject") {}

const make = Effect.gen(function* () {
  const store = yield* ConfigStore
  const init: InitProject["Service"]["init"] = store.readConfig.pipe(
    Effect.map((config) => ({ success: true as const, config, created: false })),
    Effect.catchTag("ConfigNotFoundError", () =>
      Effect.as(store.writeConfig(DEFAULT_CONFIG), {
        success: true as const,
        config: DEFAULT_CONFIG,
        created: true,
      }),
    ),
  )
  return { init }
})

/** Live layer of the init use case. */
export const InitProjectLive = Layer.effect(InitProject, make)
