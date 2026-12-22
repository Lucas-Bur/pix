import { Effect, Schema } from "effect"
import { Argument, CliError, Command } from "effect/cli"

import { Display, ProjectRegistry } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"

const listCommand = Command.make("list", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const projects = yield* (yield* ProjectRegistry).list
    yield* d.json({ projects })
    if (projects.length === 0) return yield* d.log("No project was indexed yet.", "info")
    yield* Effect.forEach(projects, ({ name, root, worktree }) =>
      d.text(`${name}  ${root}${worktree ? "  (worktree)" : ""}`),
    )
  }),
).pipe(Command.withDescription("List all indexed projects with their names and paths"))

const nameCommand = Command.make(
  "name",
  {
    name: Argument.String("name").pipe(
      Argument.withSchema(Schema.Trimmed.check(Schema.isNonEmpty())),
      Argument.withDescription("New name of the current project for --project"),
    ),
  },
  ({ name }) =>
    Effect.gen(function* () {
      const d = yield* Display
      const project = yield* (yield* ProjectRegistry).rename(name)
      yield* d.json(project)
      yield* d.log(`${project.root} is now called "${project.name}".`, "success")
    }).pipe(Effect.catch(reportError)),
).pipe(Command.withDescription("Give the current project a name for --project"))

/** CLI command: pix project list|name */
export const projectCommand = Command.make(
  "project",
  {},
  () => new CliError.ShowHelp({ commandPath: ["pix", "project"], errors: [] }),
).pipe(
  Command.withSubcommands([listCommand, nameCommand]),
  Command.withDescription("List indexed projects and name them for the global --project flag"),
  Command.withShortDescription("Manage indexed projects"),
)
