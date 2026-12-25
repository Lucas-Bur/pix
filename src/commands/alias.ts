import { Effect, Option } from "effect"
import { Argument, CliError, Command } from "effect/cli"

import { addAlias } from "../application/query-aliases.js"
import { Display, QueryAliasStore } from "../domain/ports.js"
import { DEFAULT_ALIAS, type QueryAlias } from "../domain/query-alias.js"
import { NonEmptyTextSchema } from "../domain/text.js"
import { reportError } from "../lib/errors/error-format.js"
import { flagsToOptions, queryAliasFlags } from "./query-options.js"

const aliasToRow = (alias: QueryAlias): readonly string[] => [
  alias.name,
  alias.query ?? "(given to pix query)",
  JSON.stringify(alias.options),
]

/** CLI command: pix alias add <name> "<query>" [query flags...] */
export const aliasAddCommand = Command.make(
  "add",
  {
    name: Argument.String("name").pipe(
      Argument.withSchema(NonEmptyTextSchema),
      Argument.withMetavar("NAME"),
      Argument.withDescription(
        `Unique alias name. The options of "${DEFAULT_ALIAS}" apply to every query`,
      ),
    ),
    query: Argument.String("query").pipe(
      Argument.withSchema(NonEmptyTextSchema),
      Argument.withMetavar("QUERY"),
      Argument.withDescription(
        "Fixed search text; leave it out to save only the options and pass the text to pix query",
      ),
      Argument.optional,
    ),
    ...queryAliasFlags,
  },
  ({ name, query, ...flags }) =>
    Effect.gen(function* () {
      const d = yield* Display
      const { alias, projects } = yield* addAlias({
        name,
        query: Option.getOrUndefined(query),
        ...flagsToOptions(flags),
      })
      yield* d.json({ ...alias, projects })
      yield* d.log(`Saved alias "${alias.name}": ${JSON.stringify(alias.options)}`, "success")
      if (projects.length > 0) {
        yield* d.log(`It searches ${projects.length} project(s)`, "info")
        yield* Effect.forEach(projects, (root) => d.text(root))
      }
    }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Save query options under a name, with or without a fixed search text. Replaces an alias with this name",
  ),
  Command.withShortDescription("Save a query alias"),
  Command.withExamples([
    {
      command: "pix alias add default --root . --root 'repos/*'",
      description: "Let every query search this project and all Git repositories in repos",
    },
    {
      command: "pix alias add backend --root repos/api --root repos/service",
      description: 'Save projects for pix query --alias backend "address types"',
    },
  ]),
)

/** CLI command: pix alias list [--json] */
export const aliasListCommand = Command.make("list", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const aliases = yield* (yield* QueryAliasStore).list
    yield* d.json(aliases)
    if (aliases.length === 0) {
      yield* d.log("No aliases saved", "warn")
    } else {
      yield* d.table(["Name", "Query", "Options"], aliases.map(aliasToRow))
    }
  }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withAlias("ls"),
  Command.withDescription("List every saved query alias and its persisted retrieval settings"),
  Command.withShortDescription("List saved query aliases"),
)

/** CLI command: pix alias remove <name> */
export const aliasRemoveCommand = Command.make(
  "remove",
  {
    name: Argument.String("name").pipe(
      Argument.withSchema(NonEmptyTextSchema),
      Argument.withMetavar("NAME"),
      Argument.withDescription("Alias name to delete"),
    ),
  },
  ({ name }) =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* (yield* QueryAliasStore).remove(name)
      yield* d.json({ removed: name })
      yield* d.log(`Removed alias "${name}"`, "success")
    }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withAlias("rm"),
  Command.withDescription("Delete a saved query alias"),
  Command.withShortDescription("Delete a saved query alias"),
  Command.withExamples([
    { command: "pix alias remove backend", description: "Delete the alias backend" },
  ]),
)

/**
 * Build the alias namespace. Subcommands are supplied by the caller so cli.ts can provide layers to
 * the leaves while the unit tests pass raw leaves (whose services come from testLayer).
 */
export const makeAliasCommand = <const Subcommands extends readonly any[]>(
  subcommands: Subcommands,
) =>
  Command.make(
    "alias",
    {},
    () => new CliError.ShowHelp({ commandPath: ["pix", "alias"], errors: [] }),
  ).pipe(
    Command.withSubcommands(subcommands),
    Command.withDescription(
      "Create, list, and delete saved query presets. pix query --alias NAME uses one",
    ),
    Command.withShortDescription("Manage saved query presets"),
  )

/** Alias namespace with raw leaves, used by unit tests. */
export const aliasCommand = makeAliasCommand([
  aliasAddCommand,
  aliasListCommand,
  aliasRemoveCommand,
])
