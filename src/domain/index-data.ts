import { Schema } from "effect"

import { ChunkLocationSchema } from "./chunk.js"
import { IndexDevicesSchema } from "./device.js"
import { IndexDiagnosticSchema } from "./diagnostics.js"
import { sparseContractsEqual, type SparseContract } from "./sparse.js"

/** Runtime schema for chunk metadata persisted without source text. */
const StoredChunkSchema = Schema.Struct({
  ...ChunkLocationSchema.fields,
  contentHash: Schema.String,
})

/** Persisted chunk metadata inferred from StoredChunkSchema. */
export type StoredChunk = typeof StoredChunkSchema.Type

/** Runtime schema for one observed source file in the index manifest. */
const FileManifestEntrySchema = Schema.Struct({
  file: Schema.String,
  mtimeMs: Schema.Finite,
  size: Schema.Finite,
  contentHash: Schema.String,
})

/** Persisted source-file observation inferred from FileManifestEntrySchema. */
export type FileManifestEntry = typeof FileManifestEntrySchema.Type

/** Runtime schema for index metadata persisted in `.pix/index.db`. */
const IndexMetaSchema = Schema.Struct({
  dims: Schema.Finite,
  model: Schema.String,
  lastIndex: Schema.Finite,
  chunkTokens: Schema.Finite,
  diagnostics: Schema.Array(IndexDiagnosticSchema),
  devices: IndexDevicesSchema,
})

/** Domain type inferred from IndexMetaSchema. */
export type IndexMeta = typeof IndexMetaSchema.Type

/** Settings that decide whether the chunks and vectors of an index can be reused. */
export interface IndexContract {
  /** Dense model identity, including any external artifact. */
  readonly model: string
  readonly dims: number
  /** Resolved composite token limit of a chunk. */
  readonly chunkTokens: number
  readonly sparseContract: SparseContract
}

/** Whether a stored index was built with the given settings. */
export const fitsContract = (
  index: {
    readonly meta: Omit<IndexContract, "sparseContract">
    readonly sparseContract: SparseContract
  },
  contract: IndexContract,
): boolean =>
  index.meta.model === contract.model &&
  index.meta.dims === contract.dims &&
  index.meta.chunkTokens === contract.chunkTokens &&
  sparseContractsEqual(index.sparseContract, contract.sparseContract)
