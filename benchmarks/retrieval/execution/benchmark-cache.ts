import path from "node:path"

import type { Chunk } from "../../../src/domain/chunk.js"
import { SPARSE_CONTRACT } from "../../../src/domain/sparse.js"
import { contentHash } from "../../../src/lib/content-hash.js"

const CACHE_ROOT = path.resolve("benchmarks/.cache/retrieval/v2")

/**
 * Database with the vectors of one prepared corpus. The name depends on everything that the vectors
 * depend on: the chunks, the Dense model with its settings, and the Sparse model. Rankings are not
 * stored, because they would outlive a change to the scorers.
 */
export const benchmarkIndexPath = (
  chunks: readonly Pick<Chunk, "id" | "text">[],
  denseSettings: string,
): string => {
  const identity = JSON.stringify([
    denseSettings,
    SPARSE_CONTRACT,
    chunks.map(({ id, text }) => [id, text]),
  ])
  return path.join(CACHE_ROOT, `${contentHash(identity)}.db`)
}
