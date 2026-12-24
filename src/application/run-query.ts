import { Effect } from "effect"

import { sumMissingParsers } from "../domain/diagnostics.js"
import { AliasValidationError, ProjectSearchError } from "../domain/errors.js"
import { ProjectRegistry, ProjectSearch, QueryAliasStore } from "../domain/ports.js"
import { DEFAULT_ALIAS } from "../domain/query-alias.js"
import {
  givenOptions,
  normalizeQueryRequest,
  type ProjectQueryResponse,
  type QueryInput,
  type QueryRequest,
  type QueryResponse,
  type QueryWarning,
  type SavedQueryOptions,
} from "../domain/query.js"
import { clampTopK } from "../lib/config/validation.js"
import { applyCharBudget } from "../lib/formatting/search-output.js"
import { withinDirectory } from "../lib/path-filter.js"
import { mergeProjects } from "../lib/retrieval/merge-projects.js"
import { IndexProject } from "./index-project.js"
import { QueryProject } from "./query-project.js"

const MIN_TOP_K = 1
const MAX_TOP_K = 100

/** Each project needs a process with its own index in memory. Half the cores remain for the models. */
const PARALLEL_PROJECTS = Math.max(2, Math.min(8, Math.floor(navigator.hardwareConcurrency / 2)))

const clampTop = (requested: number) => {
  const { value, clamped } = clampTopK(requested, MIN_TOP_K, MAX_TOP_K)
  return {
    top: value,
    warnings: clamped ? [{ _tag: "TopKClamped" as const, requested, applied: value }] : [],
  }
}

/** Refresh the index of the current project and search it. */
export const queryCurrentProject = (input: QueryRequest) =>
  Effect.gen(function* () {
    const request = normalizeQueryRequest(input)
    const { top, warnings } = clampTop(request.top)
    const indexProject = yield* IndexProject
    const queryProject = yield* QueryProject
    // Server start-up dominates the first query, so it overlaps with the freshness check.
    const [indexResult] = yield* Effect.all(
      [
        indexProject.index({ onlyPaths: request.onlyPath, brief: true }),
        queryProject.prepareModels,
      ],
      { concurrency: 2 },
    )
    const response = yield* queryProject.queryProject(request.query, {
      topK: top,
      ...(request.ignorePath.length > 0 && { ignorePaths: request.ignorePath }),
      ...(request.onlyPath.length > 0 && { onlyPaths: request.onlyPath }),
      contextLines: request.contextLines,
      noContent: request.noContent,
      groupByFile: request.groupByFile,
    })

    // Once per language and index, because leaving out a parser can be intended.
    const parsers = indexResult.newlyMissingParsers
    return {
      root: process.cwd(),
      dense: response.dense,
      ...(response.weights && { weights: response.weights }),
      ...(indexResult.excludedRepositories.length > 0 && {
        excludedRepositories: indexResult.excludedRepositories,
      }),
      indexRefresh: {
        kind: indexResult.refresh,
        processedFiles: indexResult.processedFiles,
        reusedFiles: indexResult.reusedFiles,
        cacheHits: indexResult.cacheHits,
        cacheMisses: indexResult.cacheMisses,
      },
      results: response.results,
      validationErrors: response.validationErrors,
      warnings: [
        ...warnings,
        ...(parsers.length > 0 ? [{ _tag: "ParsersMissing" as const, parsers }] : []),
      ],
    } satisfies ProjectQueryResponse
  })

/** Path patterns of a request, limited to the named directories of one project. */
const pathsWithin = (directories: readonly string[], request: QueryRequest) => {
  if (directories.includes("")) return {}
  const limit = (patterns: readonly string[]) =>
    directories.flatMap((directory) => withinDirectory(directory, patterns))
  return {
    onlyPath: limit(request.onlyPath ?? []),
    ...(request.ignorePath?.length && { ignorePath: limit(request.ignorePath) }),
  }
}

/** Request with all saved options applied, and the directory its roots are relative to. */
export interface QueryPlan {
  readonly request: QueryRequest
  /** Undefined for roots of the caller, which are relative to the start directory. */
  readonly base: string | undefined
}

const withSaved = ({ request, base }: QueryPlan, saved: SavedQueryOptions): QueryPlan => ({
  request: { ...saved, ...request },
  base: !request.roots && saved.roots?.length ? process.cwd() : base,
})

/** Fill a request with the options of its alias and then with those of the default alias. */
export const planQuery = ({ query: text, alias: name, ...options }: QueryInput) =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    const presets = [
      ...(name === undefined ? [] : [yield* store.get(name)]),
      ...(yield* store.list).filter((saved) => saved.name === DEFAULT_ALIAS),
    ]
    const query = text ?? presets.find((preset) => preset.query !== undefined)?.query
    if (query === undefined) {
      return yield* new AliasValidationError({
        name: name ?? DEFAULT_ALIAS,
        message: `${name === undefined ? "The query" : `Alias "${name}"`} has no search text. Pass one.`,
      })
    }
    return presets.reduce<QueryPlan>((plan, preset) => withSaved(plan, preset.options), {
      request: { ...givenOptions(options), query },
      base: undefined,
    })
  })

/** One warning for the parsers that any of the searched projects is missing. */
const parserWarning = (warnings: readonly QueryWarning[]): readonly QueryWarning[] => {
  const parsers = sumMissingParsers(
    warnings.flatMap((warning) => (warning._tag === "ParsersMissing" ? warning.parsers : [])),
  )
  return parsers.length > 0 ? [{ _tag: "ParsersMissing", parsers }] : []
}

/** Search several projects and rank their results together. */
const queryProjects = (names: readonly string[], { request, base }: QueryPlan) =>
  Effect.gen(function* () {
    const registry = yield* ProjectRegistry
    const search = yield* ProjectSearch
    const { top, warnings } = clampTop(normalizeQueryRequest(request).top)
    const directories = new Map<string, readonly string[]>()
    const projects = yield* Effect.forEach(names, (name) => registry.resolve(name, base))
    for (const { root, directory } of projects.flat()) {
      directories.set(root, [...new Set([...(directories.get(root) ?? []), directory])])
    }
    if (directories.size === 0) {
      return yield* new ProjectSearchError({
        message: `There is no Git repository in ${names.join(", ")}`,
      })
    }
    const { roots: _, maxCharacters: _budget, ...options } = request
    const responses = yield* Effect.forEach(
      directories,
      ([root, named]) => search.search(root, { ...options, ...pathsWithin(named, request), top }),
      { concurrency: PARALLEL_PROJECTS },
    )
    const [first] = responses
    const other = responses.find(({ dense }) => dense.identity !== first?.dense.identity)
    if (first && other) {
      return yield* new ProjectSearchError({
        message: `${first.root} and ${other.root} use different embedding models (${first.dense.model} and ${other.dense.model}), so their results cannot be compared`,
      })
    }

    const excludedRepositories = responses
      .flatMap((response) => response.excludedRepositories ?? [])
      .map(({ directory, names }) => ({
        directory,
        names: names.filter((name) => !directories.has(`${directory}/${name}`)),
      }))
      .filter(({ names }) => names.length > 0)
    const total = (field: "processedFiles" | "reusedFiles" | "cacheHits" | "cacheMisses") =>
      responses.reduce((sum, { indexRefresh }) => sum + indexRefresh[field], 0)
    const kinds = new Set(responses.map(({ indexRefresh }) => indexRefresh.kind))
    return {
      ...(excludedRepositories.length > 0 && { excludedRepositories }),
      indexRefresh: {
        kind: (["full", "incremental"] as const).find((kind) => kinds.has(kind)) ?? "none",
        processedFiles: total("processedFiles"),
        reusedFiles: total("reusedFiles"),
        cacheHits: total("cacheHits"),
        cacheMisses: total("cacheMisses"),
      },
      results: mergeProjects(request, responses).slice(0, top),
      validationErrors: responses.flatMap(({ validationErrors }) => validationErrors),
      warnings: [...warnings, ...parserWarning(responses.flatMap(({ warnings }) => warnings))],
    } satisfies QueryResponse
  })

const applyBudget = (
  { noContent, maxCharacters }: QueryRequest,
  response: QueryResponse,
): QueryResponse => {
  if (noContent || maxCharacters === undefined) return response
  const { results, truncated } = applyCharBudget(response.results, maxCharacters)
  if (!truncated) return response
  const omittedResults = response.results.length - results.length
  return {
    ...response,
    results,
    warnings: [...response.warnings, { _tag: "TextTruncated", maxCharacters, omittedResults }],
  }
}

/** Search the current project within the character budget of the request. */
export const searchCurrentProject = ({ request }: QueryPlan) =>
  Effect.map(queryCurrentProject(request), (response) => applyBudget(request, response))

/** Search the projects named by `roots` within the character budget of the request. */
export const searchProjects = (plan: QueryPlan) =>
  Effect.map(queryProjects(plan.request.roots ?? [], plan), (response) =>
    applyBudget(plan.request, response),
  )

/** Whether a plan leaves the index of the current project closed. */
export const searchesProjects = ({ request }: QueryPlan) => (request.roots?.length ?? 0) > 0

/** Apply saved options to a request and run it. `fallback` replaces built-in defaults. */
export const runQuery = (input: QueryInput, fallback: SavedQueryOptions = {}) =>
  Effect.gen(function* () {
    const { request, base } = yield* planQuery(input)
    const plan: QueryPlan = { request: { ...fallback, ...request }, base }
    return searchesProjects(plan) ? yield* searchProjects(plan) : yield* searchCurrentProject(plan)
  })
