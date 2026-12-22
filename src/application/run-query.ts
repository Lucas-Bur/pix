import { Effect } from "effect"

import { ProjectSearchError } from "../domain/errors.js"
import { ProjectRegistry, ProjectSearch } from "../domain/ports.js"
import {
  normalizeQueryRequest,
  type ProjectQueryResponse,
  type QueryRequest,
  type QueryResponse,
} from "../domain/query.js"
import { clampTopK } from "../lib/config/validation.js"
import { applyCharBudget } from "../lib/formatting/search-output.js"
import { withinDirectory } from "../lib/path-filter.js"
import { mergeProjects } from "../lib/retrieval/merge-projects.js"
import { IndexProject } from "./index-project.js"
import { QueryProject } from "./query-project.js"

const MIN_TOP_K = 1
const MAX_TOP_K = 100

/** Each project needs a process with its own index in memory. */
const PARALLEL_PROJECTS = 4

const clampRequest = (request: QueryRequest) => {
  const requested = normalizeQueryRequest(request).top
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
    const { top, warnings } = clampRequest(input)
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
      profile: request.profile,
    })

    return {
      root: process.cwd(),
      dense: response.dense,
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
      warnings,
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

/** Search several projects and rank their results together. */
const queryProjects = (names: readonly string[], request: QueryRequest) =>
  Effect.gen(function* () {
    const registry = yield* ProjectRegistry
    const search = yield* ProjectSearch
    const { top, warnings } = clampRequest(request)
    const directories = new Map<string, readonly string[]>()
    for (const { root, directory } of yield* Effect.forEach(names, registry.resolve)) {
      directories.set(root, [...new Set([...(directories.get(root) ?? []), directory])])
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
      warnings,
    } satisfies QueryResponse
  })

const applyBudget = (request: QueryRequest, response: QueryResponse): QueryResponse =>
  request.noContent
    ? response
    : { ...response, results: applyCharBudget(response.results, request.maxCharacters).results }

/** Search the current project within the character budget of the request. */
export const searchCurrentProject = (request: QueryRequest) =>
  Effect.map(queryCurrentProject(request), (response) => applyBudget(request, response))

/** Search the projects named by `roots` within the character budget of the request. */
export const searchProjects = (request: QueryRequest) =>
  Effect.map(queryProjects(request.roots ?? [], request), (response) =>
    applyBudget(request, response),
  )

/** Search the projects named by `roots`, or the current project without them. */
export const runQuery = (request: QueryRequest) =>
  Effect.gen(function* () {
    return request.roots && request.roots.length > 0
      ? yield* searchProjects(request)
      : yield* searchCurrentProject(request)
  })
