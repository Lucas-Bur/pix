import { Effect } from "effect"

import { AliasValidationError } from "../domain/errors.js"
import { QueryAliasStore } from "../domain/ports.js"
import type { AliasAddRequest, AliasRunRequest } from "../domain/query-alias.js"
import type { AliasNameRequestSchema } from "../domain/query-alias.js"
import type { SavedQueryOptions } from "../domain/query.js"
import { planQuery, runPlan } from "./run-query.js"

/** Keep only the options that differ from the behaviour without them. */
export const savedOptions = (request: SavedQueryOptions): SavedQueryOptions => ({
  ...(request.roots !== undefined && request.roots.length > 0 && { roots: request.roots }),
  ...(request.top !== undefined && { top: request.top }),
  ...(request.contextLines !== undefined && { contextLines: request.contextLines }),
  ...(request.ignorePath !== undefined &&
    request.ignorePath.length > 0 && { ignorePath: request.ignorePath }),
  ...(request.onlyPath !== undefined &&
    request.onlyPath.length > 0 && { onlyPath: request.onlyPath }),
  ...(request.maxCharacters !== undefined && { maxCharacters: request.maxCharacters }),
  ...(request.groupByFile === false && { groupByFile: false }),
  ...(request.noContent === true && { noContent: true }),
  ...(request.profile !== undefined && { profile: request.profile }),
})

/** Create or replace a query alias. */
export const addAlias = (request: AliasAddRequest) =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    return yield* store.save(request.name, request.query, savedOptions(request))
  })

/** List saved query aliases in stable name order. */
export const listAliases = Effect.gen(function* () {
  const store = yield* QueryAliasStore
  return yield* store.list
})

/** Remove a query alias. */
export const removeAlias = (request: typeof AliasNameRequestSchema.Type) =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    yield* store.remove(request.name)
    return { removed: request.name }
  })

/** Resolve a saved alias, the overrides of the request, and the project defaults. */
export const planAlias = ({ aliasName, query: text, ...overrides }: AliasRunRequest) =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    const alias = yield* store.get(aliasName)
    const query = text ?? alias.query
    if (query === undefined) {
      return yield* new AliasValidationError({
        name: aliasName,
        message: `Alias "${aliasName}" has no saved query. Pass the search text after its name.`,
      })
    }
    return yield* planQuery({ query, ...overrides }, alias.options)
  })

/** Run a saved alias through the shared query application API. */
export const runAlias = (request: AliasRunRequest) => Effect.flatMap(planAlias(request), runPlan)
