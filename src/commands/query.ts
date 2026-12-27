import { Effect, Option, type Layer } from "effect"
import { Command } from "effect/cli"

import { givenOptions } from "../domain/query.js"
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
    executeQuery(
      {
        query: Option.getOrUndefined(query),
        alias: Option.getOrUndefined(alias),
        ...givenOptions(flagsToOptions(flags)),
      },
      copy,
      projectLayer,
    ).pipe(Effect.catch(reportError)),
  ).pipe(
    Command.withAlias("q"),
    Command.withDescription(
      "Search code and documents by meaning and by words. Reads new and changed files into the index first. The similarity of a result, from 0 to 1, says how similar its text is to the query. The order also counts names and words. If tests rank above the code they test, check that pix config --lower-tests is on",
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
