import { Effect } from "effect"

import { QueryAliasStore } from "../domain/ports.js"
import { givenOptions, type SavedQueryOptions } from "../domain/query.js"

interface AliasInput extends SavedQueryOptions {
  readonly name: string
  readonly query?: string | undefined
}

/** Create or replace a query alias. */
export const addAlias = ({ name, query, ...options }: AliasInput) =>
  Effect.flatMap(QueryAliasStore, (store) => store.save(name, query, givenOptions(options)))
