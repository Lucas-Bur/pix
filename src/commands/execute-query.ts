import { Effect, type Layer } from "effect"

import { logQuery } from "../application/log-query.js"
import {
  planQuery,
  searchCurrentProject,
  searchesProjects,
  searchProjects,
} from "../application/run-query.js"
import type { ClipboardError } from "../domain/errors.js"
import { Clipboard, Display } from "../domain/ports.js"
import type { QueryInput, QueryResponse, QueryWarning } from "../domain/query.js"
import { errorText, formatError, markReported } from "../lib/errors/error-format.js"
import { formatMissingParsers } from "../lib/formatting/diagnostics.js"
import { formatExcludedRepositories } from "../lib/formatting/repositories.js"
import { formatResult, startOfText, toQueryOutput } from "../lib/formatting/search-output.js"

/** Characters of the search text that fit into a terminal line. The event log gets all of it. */
const MAX_SHOWN_QUERY = 55

const formatWarning = (warning: QueryWarning): string => {
  switch (warning._tag) {
    case "TopKClamped":
      return `topK clamped from ${warning.requested} to ${warning.applied}`
    case "TextTruncated":
      return `Output limited to ${warning.maxCharacters} characters, ${warning.omittedResults} further result(s) left out`
    case "ParsersMissing":
      return formatMissingParsers(warning.parsers) ?? ""
  }
}

/** Print the results. With `--json`, a failed copy adds the fields of an error to the same object. */
const renderResults = (
  d: typeof Display.Service,
  response: QueryResponse,
  copyError?: ClipboardError,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { root, excludedRepositories, results, warnings } = response
    yield* d.json({ ...(copyError && formatError(copyError)), ...toQueryOutput(response) })

    if (results.length === 0) {
      // A tiny character limit can leave out every result. The warning already says so.
      if (!warnings.some(({ _tag }) => _tag === "TextTruncated")) {
        yield* d.log("No results found", "warn")
      }
    } else {
      if (root !== undefined) yield* d.log(`Paths are relative to ${root}`, "info")
      yield* Effect.forEach(results, (result) =>
        d.text(formatResult(result), formatResult({ ...result, text: null })),
      )
    }
    yield* Effect.forEach(formatExcludedRepositories(excludedRepositories ?? []), (line) =>
      d.log(line, "info"),
    )
  })

/**
 * Run a query, log it, and present it through the CLI adapter. `projectLayer` is only built to
 * search the current project, because it opens its index. A search of other projects leaves the
 * current directory unchanged.
 */
export const executeQuery = <ROut, E, RIn>(
  input: QueryInput,
  copy: boolean,
  projectLayer: Layer.Layer<ROut, E, RIn>,
) =>
  Effect.gen(function* () {
    const d = yield* Display
    const response = yield* logQuery(
      "cli",
      input,
      Effect.gen(function* () {
        const plan = yield* planQuery(input)
        const { query } = plan.request
        const line = query.replace(/\s+/gu, " ")
        const shown =
          line.length > MAX_SHOWN_QUERY ? `${startOfText(line, MAX_SHOWN_QUERY)}...` : line
        yield* d.log(`Searching for: ${shown}`, "info", `Searching for: ${query}`)
        return yield* d.spinner(
          "Searching...",
          Effect.gen(function* () {
            if (searchesProjects(plan)) return yield* searchProjects(plan)
            return yield* searchCurrentProject(plan).pipe(Effect.provide(projectLayer))
          }),
        )
      }),
    )

    yield* Effect.forEach(response.warnings, (warning) =>
      // A new index of the current project already named them before it started. Only a search of
      // several projects has no root.
      warning._tag === "ParsersMissing" &&
      response.indexRefresh.kind === "full" &&
      response.root !== undefined
        ? Effect.void
        : d.log(formatWarning(warning), "warn"),
    )

    if (copy && response.results.length > 0) {
      const clipboard = yield* Clipboard
      yield* clipboard.copy(response.results.map(formatResult).join("\n\n")).pipe(
        Effect.tapError((error) => {
          const formatted = formatError(error)
          return renderResults(d, response, error).pipe(
            Effect.andThen(d.log(`${formatted.code}: ${errorText(formatted)}`, "error")),
          )
        }),
        Effect.mapError(markReported),
      )
      yield* d.log(`Copied ${response.results.length} result(s) to clipboard`, "success")
    }

    yield* renderResults(d, response)
    if (copy && response.results.length === 0) {
      yield* d.log("Nothing was copied, because the output contains no results", "warn")
    }
  })
