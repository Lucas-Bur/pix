import type { SparseVector } from "../../domain/sparse.js"

/** Output projection of a masked-language-model head whose weights are tied to the embeddings. */
export interface TiedPredictionHead {
  /** Row-major token embeddings. */
  readonly embeddings: Float32Array
  /** One bias per vocabulary entry. */
  readonly bias: Float32Array
}

/**
 * Weigh each token of a document by the logit the model predicts for it at its own position. Terms
 * the document does not contain are skipped, which avoids projecting onto the whole vocabulary.
 */
export const ownTokenWeights = (
  tokenIds: readonly number[],
  states: readonly (readonly number[])[],
  { embeddings, bias }: TiedPredictionHead,
  specialTokenIds: ReadonlySet<number>,
): SparseVector => {
  const width = embeddings.length / bias.length
  if (states.length !== tokenIds.length || states.some((state) => state.length !== width))
    throw new RangeError("Sparse token states do not match the document tokens")
  const weights = new Map<number, number>()
  tokenIds.forEach((tokenId, position) => {
    if (specialTokenIds.has(tokenId)) return
    const state = states[position]!
    let logit = bias[tokenId]!
    for (let index = 0; index < width; index++)
      logit += state[index]! * embeddings[tokenId * width + index]!
    if (logit > (weights.get(tokenId) ?? 0)) weights.set(tokenId, logit)
  })
  return {
    terms: [...weights]
      .map(([tokenId, logit]) => ({ tokenId, weight: Math.log1p(logit) }))
      .sort((left, right) => left.tokenId - right.tokenId),
  }
}

/** Remove duplicate and special token IDs before SQLite applies the persisted static IDF table. */
export const buildSparseQueryTokenIds = (
  tokenIds: readonly number[],
  specialTokenIds: ReadonlySet<number>,
): readonly number[] => {
  const unique = new Set<number>()
  for (const tokenId of tokenIds) {
    if (specialTokenIds.has(tokenId)) continue
    unique.add(tokenId)
  }
  return [...unique].sort((left, right) => left - right)
}
