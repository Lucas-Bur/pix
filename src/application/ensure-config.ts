import { Effect } from "effect"

import { DEFAULT_CONFIG } from "../domain/config.js"
import { ConfigError } from "../domain/errors.js"
import type { ConfigStore } from "../domain/ports.js"
import { isTooBroad } from "../lib/project-directory.js"

/**
 * Read the project config and write it first when the project has none: the defaults, or in a new
 * worktree the settings of the main checkout. The home directory needs an explicit `pix init`.
 */
export const ensureConfig = (store: ConfigStore["Service"]) =>
  Effect.gen(function* () {
    if (yield* store.configExists) return yield* store.readConfig
    const directory = process.cwd()
    if (isTooBroad(directory)) {
      return yield* new ConfigError({
        message: `${directory} is not a project. Start pix in a project, name one with --cwd or --root (roots in MCP), or run pix init to index this directory anyway`,
      })
    }
    yield* store.writeConfig(
      yield* store.readConfig.pipe(
        Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
      ),
    )
    return yield* store.readConfig
  })
