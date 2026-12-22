import { Effect } from "effect"

import { AliasValidationError } from "../domain/errors.js"
import { QueryAliasStore } from "../domain/ports.js"
import type { AliasAddRequest, AliasRunRequest } from "../domain/query-alias.js"
import type { AliasNameRequestSchema } from "../domain/query-alias.js"
import { givenOptions } from "../domain/query.js"
import { planQuery, runPlan } from "./run-query.js"

/** Create or replace a query alias. */
export const addAlias = ({ name, query, ...options }: AliasAddRequest) =>
  Effect.flatMap(QueryAliasStore, (store) => store.save(name, query, givenOptions(options)))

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
