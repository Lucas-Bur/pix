import type { EmbeddingDtype } from "../domain/dtype.js"
import type { SparseContract, SparseVector } from "../domain/sparse.js"

/** Build the content-addressed identity for one embedding contract. */
export const embeddingCacheKey = (
  contentHash: string,
  model: string,
  dims: number,
  dtype: EmbeddingDtype,
): string => `${model}\u0000${dims}\u0000${dtype}\u0000${contentHash}`

/** Build the content-addressed identity for one sparse embedding contract. */
export const sparseEmbeddingCacheKey = (contentHash: string, contract: SparseContract): string =>
  `${contract.model}\u0000${contract.modelRevision}\u0000${contract.tokenizer}\u0000${contract.tokenizerRevision}\u0000${contract.idfRevision}\u0000${contract.idfContentHash}\u0000${contentHash}`

/** Bytes per Sparse term: a Float64 weight and a Uint32 token ID. */
const SPARSE_TERM_BYTES = Float64Array.BYTES_PER_ELEMENT + Uint32Array.BYTES_PER_ELEMENT

/** Raw Float32 bytes of a Dense vector. */
export const encodeDense = (vector: Float32Array): Uint8Array =>
  new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength).slice()

/** Dense vector from its raw bytes, or `null` when the length does not match `dims`. */
export const decodeDense = (bytes: Uint8Array, dims: number): Float32Array | null =>
  bytes.byteLength === dims * Float32Array.BYTES_PER_ELEMENT
    ? new Float32Array(bytes.slice().buffer)
    : null

/** All weights of a Sparse vector followed by all token IDs. Weights keep their full precision. */
export const encodeSparse = ({ terms }: SparseVector): Uint8Array => {
  const buffer = new ArrayBuffer(terms.length * SPARSE_TERM_BYTES)
  new Float64Array(buffer, 0, terms.length).set(terms.map((term) => term.weight))
  new Uint32Array(buffer, terms.length * Float64Array.BYTES_PER_ELEMENT).set(
    terms.map((term) => term.tokenId),
  )
  return new Uint8Array(buffer)
}

/** Sparse vector from `encodeSparse` bytes, or `null` when the length is impossible. */
export const decodeSparse = (bytes: Uint8Array): SparseVector | null => {
  if (bytes.byteLength % SPARSE_TERM_BYTES !== 0) return null
  const { buffer } = bytes.slice()
  const count = bytes.byteLength / SPARSE_TERM_BYTES
  const weights = new Float64Array(buffer, 0, count)
  const tokenIds = new Uint32Array(buffer, count * Float64Array.BYTES_PER_ELEMENT)
  return { terms: Array.from(tokenIds, (tokenId, index) => ({ tokenId, weight: weights[index]! })) }
}
