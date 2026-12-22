import { Effect } from "effect"

import { denseSettingsIdentity, type Config } from "../domain/config.js"
import { ModelLoadError } from "../domain/errors.js"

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
