import { Effect, Schema } from "effect"
import { SqlClient } from "effect/sql"
import * as SqlSchema from "effect/sql/SqlSchema"

import type { SparseTerm } from "../../domain/sparse.js"
import {
  BaseChunkRow,
  BaseRefRow,
  ChunkMetadataRow,
  ChunkRow,
  DenseMatchRow,
  DenseSearchRequest,
  DocumentTextRow,
  FileManifestRow,
  FileObservationRow,
  FileMatchRow,
  FileVectorRow,
  IndexMetaRow,
  RetrievalIndexesRow,
  SparseIdfRow,
  SparseIndexMetaRow,
  SparseMatchRow,
  SparseTermRow,
  StatusRow,
} from "./schema.js"

/** Typed queries on one index database. The index of a project and its base have the same tables. */
export const makeIndexReader = (sql: SqlClient.SqlClient) => {
  const selectMeta = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: IndexMetaRow,
    execute: () => sql`
      SELECT id, model, dims, last_index, chunk_tokens, content_version, quantized,
             diagnostics, devices
      FROM index_meta WHERE id = 1
    `,
  })

  const selectChunks = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ChunkRow,
    execute: () => sql`
      SELECT ordinal, id, idx, file, start_line, end_line, start_offset, end_offset,
             content_hash, page, embedding
      FROM chunks
      ORDER BY ordinal
    `,
  })

  const selectFileChunks = SqlSchema.findAll({
    Request: Schema.String,
    Result: ChunkRow,
    execute: (file) => sql`
      SELECT ordinal, id, idx, file, start_line, end_line, start_offset, end_offset,
             content_hash, page, embedding
      FROM chunks WHERE file = ${file}
    `,
  })

  const selectSparseMeta = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: SparseIndexMetaRow,
    execute: () => sql`SELECT
      id, model, model_revision, tokenizer, tokenizer_revision, idf_revision, idf_content_hash
      FROM sparse_index_meta WHERE id = 1`,
  })

  const selectSparseTerms = SqlSchema.findAll({
    Request: Schema.Void,
    Result: SparseTermRow,
    execute: () => sql`SELECT chunk_ordinal, token_id, weight
      FROM sparse_terms ORDER BY chunk_ordinal, token_id`,
  })

  const selectSparseIdf = SqlSchema.findAll({
    Request: Schema.Void,
    Result: SparseIdfRow,
    execute: () => sql`SELECT token_id, weight FROM sparse_idf ORDER BY token_id`,
  })

  const selectChunkMetadata = SqlSchema.findAll({
    Request: Schema.Void,
    Result: ChunkMetadataRow,
    execute: () => sql`
      SELECT ordinal, id, idx, file, start_line, end_line, start_offset, end_offset, content_hash,
             page
      FROM chunks
      ORDER BY ordinal
    `,
  })

  const exactDenseSearch = SqlSchema.findAll({
    Request: DenseSearchRequest,
    Result: DenseMatchRow,
    execute: ({ embedding }) => sql`
      SELECT chunks.ordinal, scan.distance
      FROM vector_full_scan('chunks', 'embedding', ${embedding}) AS scan
      JOIN chunks ON chunks.rowid = scan.rowid
      WHERE scan.distance < 1.0
      ORDER BY scan.distance ASC, chunks.ordinal ASC
    `,
  })

  const quantizedDenseSearch = SqlSchema.findAll({
    Request: DenseSearchRequest,
    Result: DenseMatchRow,
    execute: ({ embedding }) => sql`
      SELECT chunks.ordinal, scan.distance
      FROM vector_quantize_scan('chunks', 'embedding', ${embedding}) AS scan
      JOIN chunks ON chunks.rowid = scan.rowid
      WHERE scan.distance < 1.0
      ORDER BY scan.distance ASC, chunks.ordinal ASC
    `,
  })

  /** Leaves out the imports, because every query reads this and parsing them takes longer. */
  const selectFileObservations = SqlSchema.findAll({
    Request: Schema.Void,
    Result: FileObservationRow,
    execute: () => sql`SELECT file, mtime_ms, size, content_hash FROM files ORDER BY file`,
  })

  const selectFileVectors = SqlSchema.findAll({
    Request: Schema.Void,
    Result: FileVectorRow,
    execute: () => sql`SELECT file, content_hash, embedding FROM file_vectors ORDER BY file`,
  })

  const selectDocumentTexts = SqlSchema.findAll({
    Request: Schema.Void,
    Result: DocumentTextRow,
    execute: () => sql`SELECT file, text FROM document_texts ORDER BY file`,
  })

  const selectDocumentText = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: DocumentTextRow,
    execute: (file) => sql`SELECT file, text FROM document_texts WHERE file = ${file}`,
  })

  const selectFiles = SqlSchema.findAll({
    Request: Schema.Void,
    Result: FileManifestRow,
    execute: () => sql`
      SELECT file, mtime_ms, size, content_hash, module_json AS module FROM files ORDER BY file
    `,
  })

  const selectRetrievalIndexes = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: RetrievalIndexesRow,
    execute: () => sql`
      SELECT id, bm25_json AS bm25_index, identifier_json AS identifier_index,
             import_names_json AS import_names
      FROM retrieval_indexes
      WHERE id = 1
    `,
  })

  const initializeVectors = (dims: number, table: "chunks" | "file_vectors" = "chunks") =>
    sql`SELECT vector_init(
      ${table},
      'embedding',
      ${`dimension=${dims},type=FLOAT32,distance=COSINE`}
    )`

  const fileSearch = (limit: number) =>
    SqlSchema.findAll({
      Request: DenseSearchRequest,
      Result: FileMatchRow,
      execute: ({ embedding }) => sql`
        SELECT file_vectors.file, scan.distance
        FROM vector_full_scan('file_vectors', 'embedding', ${embedding}) AS scan
        JOIN file_vectors ON file_vectors.rowid = scan.rowid
        WHERE scan.distance < 1.0
        ORDER BY scan.distance ASC, file_vectors.file ASC
        LIMIT ${limit}
      `,
    })

  /** Query weights of the given tokens. Tokens without a weight are left out. */
  const selectSparseWeights = (tokenIds: readonly number[]) =>
    SqlSchema.findAll({
      Request: Schema.Void,
      Result: SparseIdfRow,
      execute: () => sql`SELECT token_id, weight FROM sparse_idf
        WHERE token_id IN (SELECT value FROM json_each(${JSON.stringify(tokenIds)}))`,
    })(undefined)

  const sparseSearch = (weights: readonly SparseTerm[]) => {
    if (weights.length === 0) return Effect.succeed([])
    const values = sql.join(
      ", ",
      false,
    )(weights.map(({ tokenId, weight }) => sql`(${tokenId}, ${weight})`))
    return SqlSchema.findAll({
      Request: Schema.Void,
      Result: SparseMatchRow,
      execute: () => sql`
        WITH query_tokens(token_id, weight) AS (VALUES ${values})
        SELECT sparse_terms.chunk_ordinal AS ordinal,
               SUM(query_tokens.weight * sparse_terms.weight) AS score
        FROM query_tokens
        JOIN sparse_terms ON sparse_terms.token_id = query_tokens.token_id
        GROUP BY sparse_terms.chunk_ordinal
        ORDER BY score DESC, sparse_terms.chunk_ordinal ASC
      `,
    })(undefined)
  }

  /** The base of this index, or nothing for an index that stores everything itself. */
  const selectBaseRef = SqlSchema.findOneOption({
    Request: Schema.Void,
    Result: BaseRefRow,
    execute: () => sql`SELECT id, base_id, chunks, files, total_lines, byte_size FROM base_ref`,
  })

  const selectBaseChunks = SqlSchema.findAll({
    Request: Schema.Void,
    Result: BaseChunkRow,
    execute: () => sql`SELECT ordinal, base_ordinal FROM base_chunks`,
  })

  /** Totals of this database alone. With a base, `base_ref` has those of the complete index. */
  const selectOwnStatus = SqlSchema.findOne({
    Request: Schema.Void,
    Result: StatusRow,
    execute: () => sql`
      SELECT
        COUNT(*) AS chunks,
        COUNT(DISTINCT file) AS files,
        COALESCE(SUM(end_line - start_line + 1), 0) AS total_lines,
        COALESCE(SUM(length(embedding)), 0) +
          (SELECT COALESCE(SUM(length(embedding)), 0) FROM file_vectors) +
          (SELECT COALESCE(SUM(octet_length(text)), 0) FROM document_texts) +
          (SELECT COUNT(*) * 12 FROM sparse_terms) +
          (SELECT COUNT(*) * 12 FROM sparse_idf) AS byte_size
      FROM chunks
    `,
  })

  return {
    selectMeta,
    selectChunks,
    selectFileChunks,
    selectSparseMeta,
    selectSparseTerms,
    selectSparseIdf,
    selectSparseWeights,
    selectChunkMetadata,
    initializeVectors,
    exactDenseSearch,
    quantizedDenseSearch,
    sparseSearch,
    selectFileObservations,
    selectFileVectors,
    fileSearch,
    selectDocumentTexts,
    selectDocumentText,
    selectFiles,
    selectRetrievalIndexes,
    selectBaseRef,
    selectBaseChunks,
    selectOwnStatus,
  } as const
}

/** Queries of one opened index database. */
export type IndexReader = ReturnType<typeof makeIndexReader>

/** Stored texts of PDFs by file. */
export const readDocumentTexts = (reader: Pick<IndexReader, "selectDocumentTexts">) =>
  Effect.map(
    reader.selectDocumentTexts(undefined),
    (rows) => new Map(rows.map(({ file, text }) => [file, text])),
  )
