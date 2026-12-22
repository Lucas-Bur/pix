import { Schema } from "effect"

import type { Chunk, Embedding } from "../../src/domain/chunk.js"
import { ConfigSchema } from "../../src/domain/config.js"
import type { Config } from "../../src/domain/config.js"
import { ONNX_CONFIG } from "../../src/domain/config.js"
import type { IndexContract, StoredChunk } from "../../src/domain/index-data.js"
import {
  SPARSE_DOCUMENT_MODEL,
  SPARSE_DOCUMENT_REVISION,
  SPARSE_IDF_CONTENT_HASH,
  SPARSE_QUERY_MODEL,
  SPARSE_QUERY_REVISION,
} from "../../src/domain/sparse.js"
import type { SparseContract } from "../../src/domain/sparse.js"
import { contentHash } from "../../src/lib/content-hash.js"
import { deepMerge } from "./merge.js"

type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Record<string, unknown> ? DeepPartial<T[K]> : T[K]
}

export const makeConfigJson = (overrides?: DeepPartial<Config>): string =>
  JSON.stringify(Schema.decodeUnknownSync(ConfigSchema)(deepMerge(ONNX_CONFIG, overrides ?? {})))

export const TEST_CONFIG_JSON = makeConfigJson({
  embedder: { device: "auto", dtype: "fp32", batchSize: 16 },
})

/** Stable sparse contract shared by test adapters and persisted test fixtures. */
export const TEST_SPARSE_CONTRACT: SparseContract = {
  model: SPARSE_DOCUMENT_MODEL,
  modelRevision: SPARSE_DOCUMENT_REVISION,
  tokenizer: SPARSE_QUERY_MODEL,
  tokenizerRevision: SPARSE_QUERY_REVISION,
  idfRevision: SPARSE_QUERY_REVISION,
  idfContentHash: SPARSE_IDF_CONTENT_HASH,
}

/** Index settings that match the default test configuration. */
export const TEST_INDEX_CONTRACT: IndexContract = {
  model: ONNX_CONFIG.embedder.model,
  dims: 384,
  dtype: "fp32",
  chunkTokens: 512,
  sparseContract: TEST_SPARSE_CONTRACT,
}

export const makeChunk = (overrides?: Partial<Chunk>): Chunk => {
  const base: Chunk = {
    id: "a1",
    idx: 0,
    file: "/test.ts",
    startLine: 1,
    endLine: 2,
    startOffset: 0,
    endOffset: 5,
    text: "hello",
  }
  return { ...base, ...overrides }
}

export const makeEmbedding = (fill: number = 0.1): Embedding => ({
  vector: new Float32Array(384).fill(fill),
  dims: 384,
  dtype: "fp32" as const,
})

/** Build persisted chunk metadata from a working chunk fixture. */
export const makeStoredChunk = (overrides?: Partial<Chunk>): StoredChunk => {
  const chunk = makeChunk(overrides)
  const { text, ...location } = chunk
  return {
    ...location,
    contentHash: contentHash(text),
  }
}

/** Build a large deterministic index seed for command limit tests. */
export const makeLargeIndexSeed = (count: number = 150) => ({
  chunks: Array.from(
    { length: count },
    (_, index) =>
      [
        makeStoredChunk({
          id: `chunk${index}`,
          idx: index,
          file: `/src/file${index}.ts`,
          startLine: 1,
          endLine: 1,
          text: `content ${index}`,
        }),
        makeEmbedding(0),
      ] as const,
  ),
  bm25Index: {
    avgChunkLength: 2,
    chunkLengths: Array.from({ length: count }, () => 2),
    docFreqs: { test: count },
    chunkTfs: { test: Array.from({ length: count }, (_, index) => [index, 1] as const) },
  },
})
