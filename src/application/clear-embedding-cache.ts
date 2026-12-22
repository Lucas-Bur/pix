import { Context, Effect, Layer } from "effect"

import type { StoreError } from "../domain/errors.js"
import { EmbeddingCache } from "../domain/ports.js"

/** Use case for explicitly removing the embeddings shared by all projects. */
export class ClearEmbeddingCache extends Context.Service<
  ClearEmbeddingCache,
  {
    readonly clear: Effect.Effect<boolean, StoreError>
  }
>()("ClearEmbeddingCache") {}

const make = Effect.gen(function* () {
  const cache = yield* EmbeddingCache
  return { clear: cache.clear } as const
})

export const ClearEmbeddingCacheLive = Layer.effect(ClearEmbeddingCache, make)
