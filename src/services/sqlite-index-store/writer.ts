import { Clock, Effect } from "effect"
import { SqlClient } from "effect/sql"
import * as SqlSchema from "effect/sql/SqlSchema"

import { StoreError } from "../../domain/errors.js"
import { INDEX_CONTENT_VERSION, type StoredChunk } from "../../domain/index-data.js"
import type { DocumentText, PersistIndexInput } from "../../domain/ports.js"
import type { SparseTerm, SparseVector } from "../../domain/sparse.js"
import type { BaseIndex } from "./base-index.js"
import { readDocumentTexts } from "./reader.js"
import {
  BaseRefRow,
  type ChunkMetadataRow,
  ChunkRow,
  FileManifestRow,
  FileVectorRow,
  IndexMetaRow,
  RetrievalIndexesRow,
  SparseIndexMetaRow,
} from "./schema.js"
import { asStoreError } from "./store-error.js"

const validateVector = (
  vector: Float32Array,
  dims: number,
  expectedDims: number,
): Effect.Effect<void, StoreError> =>
  vector.length === dims && dims === expectedDims
    ? Effect.void
    : Effect.fail(
        new StoreError({
          message: `Invalid embedding dimensions: expected ${expectedDims}, got ${vector.length}/${dims}`,
        }),
      )

/** Same position and text. Lines are compared because text before the chunk may have changed. */
const isSameChunk = (known: ChunkMetadataRow, chunk: StoredChunk): boolean =>
  known.contentHash === chunk.contentHash &&
  known.startOffset === chunk.startOffset &&
  known.startLine === chunk.startLine &&
  known.endLine === chunk.endLine &&
  known.page === (chunk.page ?? null) &&
  known.idx === chunk.idx

/**
 * Writes the rows of an index. The caller owns the transaction, because it also decides about
 * quantization and everything that follows a commit.
 */
export const makeIndexWriter = (sql: SqlClient.SqlClient) => {
  const insertMeta = SqlSchema.void({
    Request: IndexMetaRow.insert,
    execute: ({
      id,
      model,
      dims,
      lastIndex,
      chunkTokens,
      contentVersion,
      quantized,
      diagnostics,
      devices,
    }) => sql`
    INSERT INTO index_meta (
      id, model, dims, last_index, chunk_tokens, content_version, quantized, diagnostics,
      devices
    )
    VALUES (
      ${id}, ${model}, ${dims}, ${lastIndex}, ${chunkTokens}, ${contentVersion}, ${quantized},
      ${diagnostics}, ${devices}
    )
  `,
  })

  const insertChunk = SqlSchema.void({
    Request: ChunkRow.insert,
    execute: (row) => sql`
    INSERT INTO chunks (
      ordinal, id, idx, file, start_line, end_line, start_offset, end_offset, content_hash,
      page, embedding
    ) VALUES (
      ${row.ordinal}, ${row.id}, ${row.idx}, ${row.file}, ${row.startLine}, ${row.endLine},
      ${row.startOffset}, ${row.endOffset}, ${row.contentHash}, ${row.page},
      vector_as_f32(${row.embedding}, ${row.embedding.byteLength / Float32Array.BYTES_PER_ELEMENT})
    )
  `,
  })

  const insertSparseMeta = SqlSchema.void({
    Request: SparseIndexMetaRow.insert,
    execute: ({
      id,
      model,
      modelRevision,
      tokenizer,
      tokenizerRevision,
      idfRevision,
      idfContentHash,
    }) =>
      sql`INSERT INTO sparse_index_meta (
      id, model, model_revision, tokenizer, tokenizer_revision, idf_revision, idf_content_hash
    ) VALUES (
      ${id}, ${model}, ${modelRevision}, ${tokenizer}, ${tokenizerRevision}, ${idfRevision},
      ${idfContentHash}
    )`,
  })

  const insertSparseTerms = (chunkOrdinal: number, vector: SparseVector) => {
    return Effect.gen(function* () {
      for (let start = 0; start < vector.terms.length; start += 500) {
        const values = sql.join(
          ", ",
          false,
        )(
          vector.terms
            .slice(start, start + 500)
            .map(({ tokenId, weight }) => sql`(${chunkOrdinal}, ${tokenId}, ${weight})`),
        )
        yield* sql`INSERT INTO sparse_terms (chunk_ordinal, token_id, weight) VALUES ${values}`
      }
    })
  }

  const insertSparseIdf = (terms: readonly SparseTerm[]) => {
    return Effect.gen(function* () {
      for (let start = 0; start < terms.length; start += 500) {
        const values = sql.join(
          ", ",
          false,
        )(
          terms
            .slice(start, start + 500)
            .map(({ tokenId, weight }) => sql`(${tokenId}, ${weight})`),
        )
        yield* sql`INSERT INTO sparse_idf (token_id, weight) VALUES ${values}`
      }
    })
  }

  const insertFile = SqlSchema.void({
    Request: FileManifestRow.insert,
    execute: ({ file, mtimeMs, size, contentHash, module }) => sql`
    INSERT INTO files (file, mtime_ms, size, content_hash, module_json)
    VALUES (${file}, ${mtimeMs}, ${size}, ${contentHash}, ${module})
  `,
  })

  const insertFileVector = SqlSchema.void({
    Request: FileVectorRow.insert,
    execute: ({ file, contentHash, embedding }) => sql`
    INSERT INTO file_vectors (file, content_hash, embedding)
    VALUES (${file}, ${contentHash}, vector_as_f32(${embedding}, ${embedding.byteLength / Float32Array.BYTES_PER_ELEMENT}))
  `,
  })

  /** Store the text of each PDF, unless the base already has the same one. */
  const insertDocumentTexts = (
    texts: readonly DocumentText[],
    baseTexts: ReadonlyMap<string, string>,
  ) =>
    Effect.forEach(
      texts.filter(({ file, text }) => baseTexts.get(file) !== text),
      ({ file, text }) => sql`INSERT INTO document_texts (file, text) VALUES (${file}, ${text})`,
      { discard: true },
    )

  const insertRetrievalIndexes = SqlSchema.void({
    Request: RetrievalIndexesRow.insert,
    execute: ({ id, bm25Index, identifierIndex, importNames }) => sql`
    INSERT INTO retrieval_indexes (id, bm25_json, identifier_json, import_names_json)
    VALUES (${id}, ${bm25Index}, ${identifierIndex}, ${importNames})
  `,
  })

  const insertBaseRef = SqlSchema.void({
    Request: BaseRefRow.insert,
    execute: (row) => sql`
    INSERT INTO base_ref (id, base_id, chunks, files, total_lines, byte_size)
    VALUES (${row.id}, ${row.baseId}, ${row.chunks}, ${row.files}, ${row.totalLines}, ${row.byteSize})
  `,
  })

  /** Delete all rows of the index. Run it in a transaction. */
  const clear = Effect.gen(function* () {
    yield* sql`DELETE FROM sparse_terms`
    yield* sql`DELETE FROM sparse_idf`
    yield* sql`DELETE FROM sparse_index_meta`
    yield* sql`DELETE FROM index_meta`
    yield* sql`DELETE FROM retrieval_indexes`
    yield* sql`DELETE FROM files`
    yield* sql`DELETE FROM file_vectors`
    yield* sql`DELETE FROM document_texts`
    yield* sql`DELETE FROM chunks`
    yield* sql`DELETE FROM base_ref`
    yield* sql`DELETE FROM base_chunks`
  })

  /** Store the chunks, or only their place in the base when it already has them. */
  const insertChunks = (
    input: PersistIndexInput,
    baseChunks: ReadonlyMap<string, ChunkMetadataRow>,
  ) =>
    Effect.gen(function* () {
      let ordinal = 0
      let totalLines = 0
      let byteSize = 0
      const seenFiles = new Set<string>()
      for (const [chunk, embedding, sparseVector] of input.chunks) {
        yield* validateVector(embedding.vector, embedding.dims, input.dims)
        const known = baseChunks.get(chunk.id)
        if (known && isSameChunk(known, chunk)) {
          yield* sql`INSERT INTO base_chunks (ordinal, base_ordinal)
          VALUES (${ordinal}, ${known.ordinal})`
        } else {
          yield* insertChunk({
            ordinal,
            ...chunk,
            page: chunk.page ?? null,
            embedding: new Float32Array(embedding.vector),
          })
          yield* insertSparseTerms(ordinal, sparseVector)
        }
        ordinal++
        totalLines += chunk.endLine - chunk.startLine + 1
        byteSize += embedding.vector.byteLength + sparseVector.terms.length * 12
        seenFiles.add(chunk.file)
      }
      return { chunks: ordinal, files: seenFiles.size, totalLines, byteSize }
    })

  /** Store the file vectors and return their size. A base does not provide them. */
  const insertFileVectors = ({ fileVectors, dims }: PersistIndexInput) =>
    Effect.gen(function* () {
      let bytes = 0
      for (const { file, contentHash: hash, vector } of fileVectors) {
        yield* validateVector(vector, vector.length, dims)
        yield* insertFileVector({ file, contentHash: hash, embedding: new Float32Array(vector) })
        bytes += vector.byteLength
      }
      return bytes
    })

  /**
   * Read what `base` already stores, and return the effect that replaces all rows with `input` and
   * returns the totals. Only that effect belongs in the transaction. Chunks and texts that are the
   * same in the base become references to it.
   */
  const prepare = (input: PersistIndexInput, base: BaseIndex | undefined) =>
    Effect.gen(function* () {
      const baseChunks = new Map(
        base
          ? (yield* base.reader
              .selectChunkMetadata(undefined)
              .pipe(Effect.mapError(asStoreError("read base chunks")))).map((row) => [row.id, row])
          : [],
      )
      const baseTexts = base
        ? yield* readDocumentTexts(base.reader).pipe(
            Effect.mapError(asStoreError("read base texts")),
          )
        : new Map<string, string>()
      return Effect.gen(function* () {
        yield* clear
        const chunkStats = yield* insertChunks(input, baseChunks)
        const fileBytes = yield* insertFileVectors(input)
        yield* insertDocumentTexts(input.documentTexts, baseTexts)
        const textBytes = input.documentTexts.reduce(
          (sum, { text }) => sum + Buffer.byteLength(text),
          0,
        )
        const stats = {
          ...chunkStats,
          byteSize: chunkStats.byteSize + fileBytes + textBytes,
        }
        yield* Effect.forEach(input.files, insertFile)
        yield* insertRetrievalIndexes({
          id: 1,
          bm25Index: input.bm25Index,
          identifierIndex: input.identifierIndex,
          importNames: input.importNames,
        })
        yield* insertSparseMeta({ id: 1, ...input.sparseContract })
        if (base) {
          yield* insertBaseRef({
            id: 1,
            baseId: base.id,
            ...stats,
            // Same total as an index without a base, whose status counts 12 bytes per weight.
            byteSize: stats.byteSize + input.sparseIdf.length * 12,
          })
        } else {
          yield* insertSparseIdf(input.sparseIdf)
        }
        yield* insertMeta({
          id: 1,
          model: input.model,
          dims: input.dims,
          lastIndex: yield* Clock.currentTimeMillis,
          chunkTokens: input.chunkTokens,
          contentVersion: INDEX_CONTENT_VERSION,
          quantized: 0,
          diagnostics: input.diagnostics ?? [],
          devices: input.devices ?? {},
        })
        return stats
      })
    })

  return { prepare, clear } as const
}
