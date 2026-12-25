import { Effect } from "effect"
import { Command } from "effect/cli"

import { InitProject } from "../application/init-project.js"
import { Display, ParserStore } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"
import { NO_PARSERS } from "../lib/formatting/diagnostics.js"

/** CLI command: pix init [--json] */
export const initCommand = Command.make("init", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const result = yield* Effect.flatMap(InitProject, (project) => project.init)
    const parsers = [...(yield* (yield* ParserStore).installed)]
    yield* d.json({ ...result, parsers })
    yield* d.log(
      `${result.created ? "Created" : "Using"} .pix/config.json with model "${result.config.embedder.model}". Use pix config to change project settings`,
      "success",
    )
    if (parsers.length === 0) yield* d.log(NO_PARSERS, "warn")
  }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Make the current directory a project with default settings in .pix/config.json. Only needed for a separate project inside of another one, because pix query and pix index create the settings themselves",
  ),
  Command.withShortDescription("Initialize pix in the current project"),
  Command.withExamples([
    { command: "pix init", description: "Make the current directory a project of its own" },
  ]),
)
