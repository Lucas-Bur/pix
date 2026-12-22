import { Effect, type Layer } from "effect"
import { Command } from "effect/cli"

import {
  planQuery,
  searchCurrentProject,
  searchesProjects,
  searchProjects,
} from "../application/run-query.js"
import { reportError } from "../lib/errors/error-format.js"
import { executeQuery } from "./execute-query.js"
import { flagsToOptions, queryCommandConfig } from "./query-options.js"

/**
 * CLI command: pix query "<text>" [--root PROJECT] [--top N] [--json] [--context-lines N]
 * [--ignore-path P] [--only-path P] [--max-characters N] [--no-group] [--no-content] [--profile
 * NAME] [--copy]
 *
 * `projectLayer` is only built to search the current project, because it opens its index. A search
 * with `--root` or default projects leaves the current directory unchanged.
 */
export const makeQueryCommand = <ROut, E, RIn>(projectLayer: Layer.Layer<ROut, E, RIn>) =>
  Command.make("query", queryCommandConfig, ({ query, copy, ...flags }) =>
    Effect.gen(function* () {
      const plan = yield* planQuery({ query, ...flagsToOptions(flags) })
      if (searchesProjects(plan)) return yield* executeQuery(plan, copy, searchProjects)
      const search = executeQuery(plan, copy, searchCurrentProject)
      yield* search.pipe(Effect.provide(projectLayer))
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
        command: 'pix query --json --no-content "config validation"',
        description: "Return compact machine-readable locations",
      },
    ]),
  )
