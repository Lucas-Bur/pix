import { Option, Schema } from "effect"

import { ChunkLocationSchema, type Chunk } from "../domain/chunk.js"
import { IndexDiagnosticSchema, type IndexDiagnostic } from "../domain/diagnostics.js"
import { INDEX_CONTENT_VERSION } from "../domain/index-data.js"
import { chunkId } from "./chunk-id.js"
import { getExtension } from "./config/extension.js"

const { startLine, endLine, startOffset, endOffset, page } = ChunkLocationSchema.fields

/** Chunk boundaries and diagnostics of one file without its path or text. */
const CachedChunksSchema = Schema.fromJsonString(
  Schema.Struct({
    chunks: Schema.Array(Schema.Struct({ startLine, endLine, startOffset, endOffset, page })),
    diagnostics: Schema.Array(
      Schema.Struct({
        kind: IndexDiagnosticSchema.fields.kind,
        message: IndexDiagnosticSchema.fields.message,
        parser: IndexDiagnosticSchema.fields.parser,
      }),
    ),
  }),
)

/** Chunks of one file together with the diagnostics reported while creating them. */
export interface ChunkedFile {
  readonly chunks: readonly Chunk[]
  readonly diagnostics: readonly IndexDiagnostic[]
}

/**
 * Cache key for the chunks of one file. `contract` names everything that decides about token
 * counts. The content version is part of the key because a release can change the chunker.
 * `lacksParser` keeps chunks along lines apart from those of the parser that is not installed yet.
 */
export const chunkCacheKey = (
  contract: string,
  file: string,
  fileHash: string,
  lacksParser = false,
): string =>
  [
    "chunks",
    INDEX_CONTENT_VERSION,
    contract,
    getExtension(file),
    fileHash,
    ...(lacksParser ? ["lines"] : []),
  ].join("\u0000")

/** Encode boundaries, or `null` for skipped chunks because their message names the file. */
export const encodeChunks = ({ chunks, diagnostics }: ChunkedFile): Uint8Array | null =>
  diagnostics.some((diagnostic) => diagnostic.kind !== "parser-fallback")
    ? null
    : new TextEncoder().encode(Schema.encodeSync(CachedChunksSchema)({ chunks, diagnostics }))

/** Restore the chunks for `file`, or `null` when the entry is not readable. */
export const decodeChunks = (bytes: Uint8Array, file: string, text: string): ChunkedFile | null =>
  Option.match(Schema.decodeUnknownOption(CachedChunksSchema)(new TextDecoder().decode(bytes)), {
    onNone: () => null,
    onSome: ({ chunks, diagnostics }) => ({
      chunks: chunks.map((chunk, idx) => ({
        ...chunk,
        id: chunkId(file, `${chunk.startOffset}:${chunk.endOffset}`),
        idx,
        file,
        text: text.slice(chunk.startOffset, chunk.endOffset),
      })),
      diagnostics: diagnostics.map((diagnostic) => ({ ...diagnostic, file })),
    }),
  })
