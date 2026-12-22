import { Effect } from "effect"
import { Command, Flag } from "effect/cli"

import { savedOptions } from "../application/query-aliases.js"
import { DEFAULT_CONFIG } from "../domain/config.js"
import { ConfigStore, Display, ProjectRegistry } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"
import { flagsToOptions, queryAliasFlags } from "./query-options.js"

/** CLI command: pix config query [query flags...] [--clear] */
export const queryDefaultsCommand = Command.make(
  "query",
  {
    ...queryAliasFlags,
    clear: Flag.Boolean("clear").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Remove all saved defaults"),
    ),
  },
  ({ clear, ...flags }) =>
    Effect.gen(function* () {
      const d = yield* Display
      const store = yield* ConfigStore
      const { queryDefaults: previous, ...config } = yield* store.readConfig.pipe(
        Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
      )
      const given = savedOptions(flagsToOptions(flags))
      const isGiven = Object.keys(given).length > 0
      if (!clear && !isGiven) {
        yield* d.json({ queryDefaults: previous ?? {} })
        yield* d.text(previous ? JSON.stringify(previous, null, 2) : "No query defaults saved")
        return
      }

      const registry = yield* ProjectRegistry
      const projects = yield* Effect.forEach(given.roots ?? [], (root) =>
        registry.resolve(root, process.cwd()),
      )
      yield* store.writeConfig({ ...config, ...(isGiven && { queryDefaults: given }) })
      const roots = [...new Set(projects.flat().map(({ root }) => root))]
      yield* d.json({ queryDefaults: given, roots })
      yield* d.log(isGiven ? "Saved query defaults" : "Removed query defaults", "success")
      if (given.roots) {
        yield* d.log(`Queries without --root now search ${roots.length} project(s)`, "info")
        yield* Effect.forEach(roots, (root) => d.text(root))
      }
    }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Save options that every query of this project uses unless it sets them itself. Replaces the saved defaults; without options, shows them",
  ),
  Command.withShortDescription("Manage default query options"),
  Command.withExamples([
    {
      command: "pix config query --root . --root 'repos/*'",
      description: "Search this project and all Git repositories in repos",
    },
    { command: "pix config query --clear", description: "Search only this project again" },
  ]),
)
