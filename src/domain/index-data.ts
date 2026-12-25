import { Schema } from "effect"

import { ChunkLocationSchema } from "./chunk.js"
import { IndexDevicesSchema } from "./device.js"
import { IndexDiagnosticSchema } from "./diagnostics.js"
import { FileModuleSchema } from "./import-names.js"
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
  /** Imports of the file. Matching them to files needs the paths of all files. */
  module: FileModuleSchema,
})

/** Persisted source-file observation inferred from FileManifestEntrySchema. */
export type FileManifestEntry = typeof FileManifestEntrySchema.Type

/** What tells whether a file changed. Every query reads this for all files. */
export type FileObservation = Omit<FileManifestEntry, "module">

/**
 * Counts changes to what pix reads from files: chunks, words, identifiers, and imports. Raise it
 * with such a change. Pix then builds existing indexes again and reuses the vectors of unchanged
 * chunks.
 *
 * - 1: Words keep letters outside of a-z.
 * - 2: Chunks follow the syntax tree also inside of large functions and classes.
 * - 3: Identifiers come from the whole file instead of single chunks.
 * - 4: Markdown is split at its headings.
 * - 5: Files are found by the names under which others import them.
 * - 6: Files have a vector of their own.
 * - 7: C and C++ files are parsed.
 * - 8: The scripts of Vue and Svelte components are parsed.
 */
export const INDEX_CONTENT_VERSION = 8

/** Runtime schema for index metadata persisted in `.pix/index.db`. */
const IndexMetaSchema = Schema.Struct({
  dims: Schema.Finite,
  model: Schema.String,
  lastIndex: Schema.Finite,
  chunkTokens: Schema.Finite,
  contentVersion: Schema.Finite,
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

/** Whether a stored index was built with the given settings and by the current code. */
export const fitsContract = (
  index: {
    readonly meta: Omit<IndexContract, "sparseContract"> & Pick<IndexMeta, "contentVersion">
    readonly sparseContract: SparseContract
  },
  contract: IndexContract,
): boolean =>
  index.meta.contentVersion === INDEX_CONTENT_VERSION &&
  index.meta.model === contract.model &&
  index.meta.dims === contract.dims &&
  index.meta.chunkTokens === contract.chunkTokens &&
  sparseContractsEqual(index.sparseContract, contract.sparseContract)
