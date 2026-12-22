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
    const checkout = yield* registry.checkout
    // Linked worktrees use the same aliases, so only roots inside of the checkout may be relative.
    const isOutside = (root: string) => {
      const place = path.relative(checkout, path.resolve(root))
      return path.isAbsolute(place) || /^\.\.(?:[\\/]|$)/u.test(place)
    }
    const portable = roots.map((root) => (isOutside(root) ? path.resolve(root) : root))
    const projects = yield* Effect.forEach(portable, (root) =>
      registry.resolve(root, process.cwd()),
    )
    const alias = yield* store.save(name, query, givenOptions({ roots: portable, ...options }))
    return { alias, projects: [...new Set(projects.flat().map(({ root }) => root))] }
  })
