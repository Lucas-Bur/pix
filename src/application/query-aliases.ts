import { Effect, Path } from "effect"

import { ProjectRegistry, QueryAliasStore } from "../domain/ports.js"
import { givenOptions, type SavedQueryOptions } from "../domain/query.js"

interface AliasInput extends SavedQueryOptions {
  readonly name: string
  readonly query?: string | undefined
}

/**
 * Create or replace a query alias, and return it with the projects it searches now. Roots that do
 * not exist are an error.
 */
export const addAlias = ({ name, query, roots = [], ...options }: AliasInput) =>
  Effect.gen(function* () {
    const store = yield* QueryAliasStore
    const registry = yield* ProjectRegistry
    const path = yield* Path.Path
    const checkout = yield* registry.checkoutOf(process.cwd())
    // Linked worktrees use the same aliases, but have no copy of other repositories.
    const portable = yield* Effect.forEach(roots, (root) =>
      Effect.gen(function* () {
        const absolute = path.resolve(root)
        const isShared =
          path.basename(root) !== "*" && (yield* registry.checkoutOf(absolute)) === checkout
        return isShared ? root : absolute
      }),
    )
    const projects = yield* Effect.forEach(portable, (root) =>
      registry.resolve(root, process.cwd()),
    )
    const alias = yield* store.save(name, query, givenOptions({ roots: portable, ...options }))
    return { alias, projects: [...new Set(projects.flat().map(({ root }) => root))] }
  })
