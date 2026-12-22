import { Effect, Option } from "effect"
import { Command, Flag } from "effect/cli"

import { InitProject } from "../application/init-project.js"
import { MODEL_REGISTRY } from "../domain/models.js"
import { Display } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"

/** CLI command: pix init [--json] */
export const initCommand = Command.make(
  "init",
  {
    model: Flag.Literals("model", Object.keys(MODEL_REGISTRY)).pipe(
      Flag.withMetavar("MODEL"),
      Flag.withDescription(
        "ONNX embedding model to use for Dense instead of the llama.cpp default",
      ),
      Flag.optional,
    ),
  },
  ({ model }) =>
    Effect.gen(function* () {
      const d = yield* Display
      const result = yield* d.spinner(
        "Initializing...",
        Effect.flatMap(InitProject, (svc) => svc.init(Option.getOrUndefined(model))),
      )

      yield* d.json(result)
      const action = result.created ? "Created" : Option.isSome(model) ? "Updated" : "Using"
      yield* d.log(
        `${action} .pix/config.json with model "${result.config.embedder.model}". Use pix config to change project settings.`,
        "success",
      )
    }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Create default settings if needed. Use pix config to choose models and reranking.",
  ),
  Command.withShortDescription("Initialize pix in the current project"),
)
