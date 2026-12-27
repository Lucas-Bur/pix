import { Effect, Schema, Stream } from "effect"
import { Argument, CliError, Command } from "effect/cli"
import * as Stdio from "effect/Stdio"

import { queryCurrentProject } from "../application/run-query.js"
import { Display, ProjectRegistry } from "../domain/ports.js"
import { ProjectQueryResponseSchema, QueryRequestSchema } from "../domain/query.js"
import { reportError } from "../lib/errors/error-format.js"

const RequestJson = Schema.fromJsonString(QueryRequestSchema)

/** CLI command: pix project list */
export const projectListCommand = Command.make("list", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const projects = yield* (yield* ProjectRegistry).list
    yield* d.json({ projects })
    if (projects.length === 0) return yield* d.log("No project was indexed yet.", "info")
    yield* Effect.forEach(projects, ({ name, root, worktree }) => {
      const line = `${name}  ${root}${worktree ? "  (worktree)" : ""}`
      return d.text(line, line)
    })
  }),
).pipe(
  Command.withDescription("List all indexed projects with their names and paths"),
  Command.withExamples([
    { command: "pix project list", description: "Find the names for --project and --root" },
  ]),
)

/** CLI command: pix project name <name> */
export const projectNameCommand = Command.make(
  "name",
  {
    name: Argument.String("name").pipe(
      Argument.withSchema(Schema.Trimmed.check(Schema.isNonEmpty())),
      Argument.withDescription("New name of the current project for --project and --root"),
    ),
  },
  ({ name }) =>
    Effect.gen(function* () {
      const d = yield* Display
      const project = yield* (yield* ProjectRegistry).rename(name)
      yield* d.json(project)
      yield* d.log(`${project.root} is now called "${project.name}".`, "success")
    }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription("Give the current project a name for --project and --root"),
  Command.withExamples([
    {
      command: "pix project name backend",
      description: 'Search it from anywhere with pix query --project backend "..."',
    },
  ]),
)

/**
 * Search one project for another pix process, see `ProjectSearch`. The request arrives on standard
 * input, because Windows limits the length of a command line.
 */
export const projectQueryCommand = Command.make("query", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const { stdin } = yield* Stdio.Stdio
    const input = yield* Stream.mkString(Stream.decodeText(stdin))
    const request = yield* Schema.decodeUnknownEffect(RequestJson)(input)
    const response = yield* d.spinner("Searching...", queryCurrentProject(request))
    yield* d.json(yield* Schema.encodeEffect(ProjectQueryResponseSchema)(response))
  }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Read a query as JSON and search exactly the start directory. Pix starts this itself for --root.",
  ),
)

/**
 * Build the project namespace. The caller supplies the leaves, because cli.ts gives each of them
 * its own layer.
 */
export const makeProjectCommand = <const Subcommands extends readonly any[]>(
  subcommands: Subcommands,
) =>
  Command.make(
    "project",
    {},
    () => new CliError.ShowHelp({ commandPath: ["pix", "project"], errors: [] }),
  ).pipe(
    Command.withSubcommands(subcommands),
    Command.withDescription("List indexed projects and name them for --project and --root"),
    Command.withShortDescription("Manage indexed projects"),
  )
