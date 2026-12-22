import { Effect } from "effect"

import { DEFAULT_CONFIG } from "../domain/config.js"
import type { ConfigStore } from "../domain/ports.js"

/**
 * Read the project config and write it first when the project has none: the defaults, or in a new
 * worktree the settings of the main checkout.
 */
export const ensureConfig = (store: ConfigStore["Service"]) =>
  Effect.gen(function* () {
    if (yield* store.configExists) return yield* store.readConfig
    yield* store.writeConfig(
      yield* store.readConfig.pipe(
        Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
      ),
    )
    return yield* store.readConfig
  })
