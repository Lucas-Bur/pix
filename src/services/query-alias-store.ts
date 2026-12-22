import { NodePath } from "@effect/platform-node"
import { Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"

import { AliasNotFoundError, AliasStoreError, AliasValidationError } from "../domain/errors.js"
import { QueryAliasStore } from "../domain/ports.js"
import {
  EMPTY_QUERY_ALIAS_REGISTRY,
  QueryAliasRegistrySchema,
  type QueryAlias,
  type QueryAliasRegistry,
} from "../domain/query-alias.js"
import type { SavedQueryOptions } from "../domain/query.js"
import { isPlatformReason } from "../lib/errors/platform-error.js"
import { readSettingsFile } from "./worktree.js"

const STORE_DIR = ".pix"
const ALIASES_PATH = `${STORE_DIR}/aliases.json`
const ALIASES_TEMP_PATH = `${ALIASES_PATH}.tmp`
const ALIAS_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/
const AliasRegistryJson = Schema.fromJsonString(QueryAliasRegistrySchema)

const validateName = (name: string): Effect.Effect<void, AliasValidationError> => {
  if (!ALIAS_NAME_PATTERN.test(name)) {
    return Effect.fail(
      new AliasValidationError({
        name,
        message: `Invalid alias name "${name}". Use letters, numbers, "_" or "-", starting with a letter or number.`,
      }),
    )
  }
  return Effect.void
}

const storeError = (path: string, message: string) => (cause: unknown) =>
  new AliasStoreError({ path, message, cause })

const make = Effect.gen(function* () {
  const fs = yield* FileSystem

  const readRegistry: Effect.Effect<QueryAliasRegistry, AliasStoreError> = readSettingsFile(
    ALIASES_PATH,
  ).pipe(
    Effect.provideService(FileSystem, fs),
    Effect.provide(NodePath.layer),
    Effect.mapError(storeError(ALIASES_PATH, "Failed to read aliases.json")),
    Effect.flatMap((content) =>
      Schema.decodeEffect(AliasRegistryJson)(content).pipe(
        Effect.mapError(
          storeError(
            ALIASES_PATH,
            "Invalid .pix/aliases.json. Fix the file or delete it. A linked worktree without its own file uses that of the main checkout.",
          ),
        ),
      ),
    ),
    Effect.catchIf(
      ({ cause }) => isPlatformReason(cause, "NotFound"),
      () => Effect.succeed(EMPTY_QUERY_ALIAS_REGISTRY),
    ),
  )

  const writeRegistry = (registry: QueryAliasRegistry): Effect.Effect<void, AliasStoreError> =>
    Effect.gen(function* () {
      const encoded = yield* Schema.encodeEffect(AliasRegistryJson)(registry)
      yield* fs.makeDirectory(STORE_DIR, { recursive: true })
      yield* fs.writeFileString(`${STORE_DIR}/.gitignore`, "*\n")
      yield* fs.writeFileString(ALIASES_TEMP_PATH, encoded)
      yield* fs.rename(ALIASES_TEMP_PATH, ALIASES_PATH)
    }).pipe(Effect.mapError(storeError(ALIASES_PATH, "Failed to write aliases.json")))

  const save = (
    name: string,
    query: string | undefined,
    options: SavedQueryOptions,
  ): Effect.Effect<QueryAlias, AliasStoreError | AliasValidationError> =>
    Effect.gen(function* () {
      yield* validateName(name)
      const registry = yield* readRegistry
      const entry = { ...(query !== undefined && { query }), options }
      yield* writeRegistry({ ...registry, [name]: entry })
      return { name, ...entry }
    })

  const list = readRegistry.pipe(
    Effect.map((registry) =>
      Object.entries(registry)
        .map(([name, entry]) => ({ name, ...entry }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    ),
  )

  const get = (
    name: string,
  ): Effect.Effect<QueryAlias, AliasStoreError | AliasValidationError | AliasNotFoundError> =>
    Effect.gen(function* () {
      yield* validateName(name)
      const registry = yield* readRegistry
      const entry = Object.hasOwn(registry, name) ? registry[name] : undefined
      if (entry === undefined) {
        const names = Object.keys(registry).sort().join(", ")
        return yield* new AliasNotFoundError({
          name,
          message: `Alias "${name}" not found. Saved aliases: ${names || "none"}.`,
        })
      }
      return { name, ...entry }
    })

  const remove = (
    name: string,
  ): Effect.Effect<void, AliasStoreError | AliasValidationError | AliasNotFoundError> =>
    Effect.gen(function* () {
      yield* validateName(name)
      const registry = yield* readRegistry
      if (!Object.hasOwn(registry, name)) {
        return yield* new AliasNotFoundError({
          name,
          message: `Alias "${name}" not found.`,
        })
      }
      const { [name]: _removed, ...remaining } = registry
      yield* writeRegistry(remaining)
    })

  return { save, list, get, remove } as const
})

export const QueryAliasStoreLive = Layer.effect(QueryAliasStore, make)
