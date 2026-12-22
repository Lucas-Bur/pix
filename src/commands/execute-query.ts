import { Effect, type Layer } from "effect"

import {
  searchCurrentProject,
  searchesProjects,
  searchProjects,
  type QueryPlan,
} from "../application/run-query.js"
import { Clipboard, Display } from "../domain/ports.js"
import { normalizeQueryRequest, type QueryResponse } from "../domain/query.js"
import { formatExcludedRepositories } from "../lib/formatting/repositories.js"
import { formatResult, toJsonOutput } from "../lib/formatting/search-output.js"

const renderResults = (
  d: typeof Display.Service,
  { root, excludedRepositories, indexRefresh, results, validationErrors, warnings }: QueryResponse,
  ctxLines: number,
  noContent: boolean,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* d.json({
      ...(root !== undefined && { root }),
      ...(excludedRepositories && { excludedRepositories }),
      indexRefresh,
      results: toJsonOutput(results, ctxLines, noContent),
      ...(validationErrors.length > 0 && { validationErrors }),
      ...(warnings.length > 0 && { warnings }),
    })

    if (results.length === 0) {
      yield* d.log("No results found", "warn")
    } else {
      if (root !== undefined) yield* d.log(`Paths are relative to ${root}`, "info")
      yield* Effect.forEach(results, (result) => d.text(formatResult(result, noContent)))
    }
    yield* Effect.forEach(formatExcludedRepositories(excludedRepositories ?? []), (line) =>
      d.log(line, "info"),
    )
  })

const formatClipboardResults = (results: QueryResponse["results"], noContent: boolean): string =>
  results.map((result) => formatResult(result, noContent)).join("\n\n")

/**
 * Execute a planned query and present it through the CLI adapter. `projectLayer` is only built to
 * search the current project, because it opens its index. A search of other projects leaves the
 * current directory unchanged.
 */
export const executeQuery = <ROut, E, RIn>(
  plan: QueryPlan,
  copy: boolean,
  projectLayer: Layer.Layer<ROut, E, RIn>,
) =>
  Effect.gen(function* () {
    const d = yield* Display
    const normalized = normalizeQueryRequest(plan.request)
    const response = yield* d.spinner(
      "Searching...",
      Effect.gen(function* () {
        if (searchesProjects(plan)) return yield* searchProjects(plan)
        return yield* searchCurrentProject(plan).pipe(Effect.provide(projectLayer))
      }),
    )

    yield* Effect.forEach(response.warnings, (warning) =>
      d.log(`topK clamped from ${warning.requested} to ${warning.applied}`, "warn"),
    )

    if (copy && response.results.length > 0) {
      const clipboard = yield* Clipboard
      yield* clipboard.copy(formatClipboardResults(response.results, normalized.noContent))
      yield* d.log(`Copied ${response.results.length} result(s) to clipboard`, "success")
    }

    yield* renderResults(d, response, normalized.contextLines, normalized.noContent)
  })
