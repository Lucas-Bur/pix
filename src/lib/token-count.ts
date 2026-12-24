import { Effect } from "effect"

import type { InferenceError, ModelLoadError } from "../domain/errors.js"
import type { EmbeddingLimits } from "../domain/ports.js"

type TokenCounter = (text: string) => Effect.Effect<number, ModelLoadError | InferenceError>

type TokenAwareEmbedder = {
  readonly limits: EmbeddingLimits
  readonly countTokens: TokenCounter
}

const DEFAULT_TOKEN_COUNT_CACHE_SIZE = 4_096

/** Create a cached counter that uses the larger count from the active Dense and Sparse tokenizers. */
export const createCombinedTokenCounter = (
  dense: TokenCounter,
  sparse: TokenCounter,
  maxEntries = DEFAULT_TOKEN_COUNT_CACHE_SIZE,
): TokenCounter => {
  const counts = new Map<string, number>()
  const cacheSize = Math.max(1, Math.floor(maxEntries))

  return (text: string) => {
    const cached = counts.get(text)
    if (cached !== undefined) {
      counts.delete(text)
      counts.set(text, cached)
      return Effect.succeed(cached)
    }
    return Effect.all([dense(text), sparse(text)], { concurrency: 2 }).pipe(
      Effect.map(([denseCount, sparseCount]) => {
        const count = Math.max(denseCount, sparseCount)
        if (counts.size >= cacheSize) {
          const oldest = counts.keys().next().value
          if (oldest !== undefined) counts.delete(oldest)
        }
        counts.set(text, count)
        return count
      }),
    )
  }
}

/** Characters that nearly always exceed one token. Code has three to four characters per token. */
const PREFIX_CHARACTERS_PER_TOKEN = 16

/**
 * Count only as much of a long text as it takes to exceed `maxTokens`. The result is exact up to
 * the limit. Without this, every split of a long line would tokenize the whole rest of the file.
 */
const limitTokenCounter =
  (count: TokenCounter, maxTokens: number): TokenCounter =>
  (text) =>
    Effect.gen(function* () {
      for (
        let length = maxTokens * PREFIX_CHARACTERS_PER_TOKEN;
        length < text.length;
        length *= 4
      ) {
        const tokens = yield* count(text.slice(0, length))
        if (tokens > maxTokens) return tokens
      }
      return yield* count(text)
    })

/** Token limit of a chunk: the configured one, but never more than both models accept. */
export const chunkTokenLimit = (
  configured: number | undefined,
  denseLimit: number,
  sparseLimit: number,
): number => Math.min(configured ?? Number.POSITIVE_INFINITY, denseLimit, sparseLimit)

/** Resolve the shared chunk cap and tokenizer counter used by Dense and Sparse chunk preparation. */
export const createTokenAwareChunking = (
  configuredChunkTokens: number | undefined,
  dense: TokenAwareEmbedder,
  sparse: TokenAwareEmbedder,
) => {
  const maxTokens = chunkTokenLimit(
    configuredChunkTokens,
    dense.limits.maxInputTokens,
    sparse.limits.maxInputTokens,
  )
  const counter = createCombinedTokenCounter(dense.countTokens, sparse.countTokens)
  return { maxTokens, countTokens: limitTokenCounter(counter, maxTokens) }
}
