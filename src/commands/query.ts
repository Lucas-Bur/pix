import { Effect, Option, type Layer } from "effect"
import { Command } from "effect/cli"

import { planQuery } from "../application/run-query.js"
import { reportError } from "../lib/errors/error-format.js"
import { executeQuery } from "./execute-query.js"
import { flagsToOptions, queryCommandConfig } from "./query-options.js"

/**
 * CLI command: pix query ["<text>"] [--alias NAME] [--root PROJECT] [--top N] [--json]
 * [--context-lines N] [--ignore-path P] [--only-path P] [--max-characters N] [--no-group]
 * [--no-content] [--copy]
 */
export const makeQueryCommand = <ROut, E, RIn>(projectLayer: Layer.Layer<ROut, E, RIn>) =>
  Command.make("query", queryCommandConfig, ({ query, alias, copy, ...flags }) =>
    Effect.gen(function* () {
      const plan = yield* planQuery({
        query: Option.getOrUndefined(query),
        alias: Option.getOrUndefined(alias),
        ...flagsToOptions(flags),
      })
      yield* executeQuery(plan, copy, projectLayer)
    }).pipe(Effect.catch(reportError)),
  ).pipe(
    Command.withAlias("q"),
    Command.withDescription(
      "Refresh the index when needed and search source code with hybrid lexical and semantic retrieval",
    ),
    Command.withShortDescription("Search the indexed project"),
    Command.withExamples([
      {
        command: 'pix query "release process" --root notes --root ../api --include "*.md"',
        description: "Search the Markdown files of several directories together",
      },
      {
        command: 'pix query "authentication middleware" --top 5',
        description: "Find the files that implement a concept",
      },
      {
        command: 'pix query --alias backend "address types"',
        description: "Search with the options saved in an alias",
      },
      {
        command: 'pix query --json --no-content "config validation"',
        description: "Return compact machine-readable locations",
      },
    ]),
  )
