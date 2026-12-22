import { NodePath } from "@effect/platform-node"
import { Clock, Effect, Layer, Option, Schema, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { SqlClient } from "effect/sql"
import { isSqlError } from "effect/sql/SqlError"
import * as SqlSchema from "effect/sql/SqlSchema"

import type { Embedding } from "../domain/chunk.ts"
import { denseModelIdentity, type Config } from "../domain/config.js"
import type { EmbeddingDtype, IndexMeta } from "../domain/dtype.js"
import { DtypeMismatchError, VectorDecodeError } from "../domain/dtype.js"
import { NoIndexError, StoreError } from "../domain/errors.js"
import type { StoredChunk } from "../domain/index-data.js"
import { ConfigStore, IndexStore } from "../domain/ports.js"
import type {
  ChunkEntry,
  ChunkMetadata,
  IndexSnapshot,
  IndexStats,
  IndexStatus,
  PersistIndexInput,
  RankedChunk,
  SearchData,
  SourceContent,
  SourceRequest,
} from "../domain/ports.js"
import { sparseContractsEqual } from "../domain/sparse.js"
import type { SparseContract, SparseQuery, SparseTerm, SparseVector } from "../domain/sparse.js"
import { contentHash } from "../lib/content-hash.js"
import { ConfigStoreLive } from "./config-store.js"
import { makeBaseIndexes, noBaseIndexes, type BaseIndex } from "./sqlite-index-store/base-index.js"
import { ExistingIndexDatabaseLive, SqliteIndexDatabaseLive } from "./sqlite-index-store/client.js"
import { makeIndexReader, type IndexReader } from "./sqlite-index-store/reader.js"
import {
  BaseChunkRow,
  BaseRefRow,
  type ChunkMetadataRow,
  ChunkRow,
  FileManifestRow,
  IndexMetaRow,
  RetrievalIndexesRow,
  SparseIndexMetaRow,
  type SparseTermRow,
} from "./sqlite-index-store/schema.js"

const emptyStatus: IndexStatus = {
  chunks: 0,
  files: 0,
  model: "",
  lastIndex: 0,
  totalLines: 0,
  byteSize: 0,
  validationErrors: [],
  diagnostics: [],
  devices: {},
}

const StatusRow = Schema.Struct({
  chunks: Schema.Finite,
  files: Schema.Finite,
  totalLines: Schema.Finite,
  byteSize: Schema.Finite,
})

const LEGACY_INDEX_FILES = [
  ".pix/chunks.jsonl",
  ".pix/vectors.bin",
  ".pix/index-meta.json",
  ".pix/bm25.json",
  ".pix/identifiers.json",
  ".pix/files.jsonl",
  ".pix/embedding-cache.jsonl",
] as const

const asStoreError = (message: string) => (cause: unknown) => new StoreError({ message, cause })

const copyVector = (vector: Float32Array): Float32Array<ArrayBuffer> => new Float32Array(vector)

const validateVector = (
  vector: Float32Array,
  dims: number,
  dtype: EmbeddingDtype,
  expectedDims: number,
  expectedDtype: EmbeddingDtype,
): Effect.Effect<void, StoreError> =>
  vector.length === dims && dims === expectedDims && dtype === expectedDtype
    ? Effect.void
    : Effect.fail(
        new StoreError({
          message: `Invalid embedding contract: expected ${expectedDims}/${expectedDtype}, got ${vector.length}/${dims}/${dtype}`,
        }),
      )

/** The part of an index that is stored in its base. */
interface Overlay {
  readonly base: BaseIndex
  /** Ordinals of this index by their ordinal in the base. Other base chunks are hidden. */
  readonly ordinals: ReadonlyMap<number, number>
}

/** Quantized search needs all vectors in one table, so it does not work with a base. */
const isQuantizedOnly = (config: Config): boolean => config.vectorSearch.mode === "turboquant"

const toIndexMeta = (row: IndexMetaRow): IndexMeta => ({
  model: row.model,
  dims: row.dims,
  dtype: row.dtype,
  lastIndex: row.lastIndex,
  chunkTokens: row.chunkTokens,
  diagnostics: row.diagnostics,
  devices: row.devices,
})

/** Same position and text. Lines are compared because text before the chunk may have changed. */
const isSameChunk = (known: ChunkMetadataRow, chunk: StoredChunk): boolean =>
  known.contentHash === chunk.contentHash &&
  known.startOffset === chunk.startOffset &&
  known.startLine === chunk.startLine &&
  known.endLine === chunk.endLine &&
  known.idx === chunk.idx

const matchesBase = (base: BaseIndex, input: PersistIndexInput<unknown>, model: string): boolean =>
  base.meta.model === model &&
  base.meta.dims === input.dims &&
  base.meta.dtype === input.dtype &&
  base.meta.chunkTokens === input.chunkTokens &&
  sparseContractsEqual(base.sparseContract, input.sparseContract)

const make = (directory: string | null) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const configStore = yield* ConfigStore
    const sql = yield* SqlClient.SqlClient
    const local = makeIndexReader(sql)
    const bases =
      directory === null
        ? noBaseIndexes
        : yield* makeBaseIndexes(directory).pipe(Effect.provide(NodePath.layer))
    /** Base for the next commit: the one of the current index, or a new one before the first index. */
    let currentBase: BaseIndex | undefined
    let cachedOverlay: { readonly key: string; readonly overlay: Overlay } | undefined

    const insertMeta = SqlSchema.void({
      Request: IndexMetaRow.insert,
      execute: ({
        id,
        model,
        dims,
        dtype,
        lastIndex,
        chunkTokens,
        quantized,
        diagnostics,
        devices,
      }) => sql`
      INSERT INTO index_meta (
        id, model, dims, dtype, last_index, chunk_tokens, quantized, diagnostics, devices
      )
      VALUES (
        ${id}, ${model}, ${dims}, ${dtype}, ${lastIndex}, ${chunkTokens}, ${quantized}, ${diagnostics}, ${devices}
      )
    `,
    })

    const insertChunk = SqlSchema.void({
      Request: ChunkRow.insert,
      execute: (row) => sql`
      INSERT INTO chunks (
        ordinal, id, idx, file, start_line, end_line, start_offset, end_offset, content_hash,
        embedding
      ) VALUES (
        ${row.ordinal}, ${row.id}, ${row.idx}, ${row.file}, ${row.startLine}, ${row.endLine},
        ${row.startOffset}, ${row.endOffset}, ${row.contentHash},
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
      execute: ({ file, mtimeMs, size, contentHash }) => sql`
      INSERT INTO files (file, mtime_ms, size, content_hash)
      VALUES (${file}, ${mtimeMs}, ${size}, ${contentHash})
    `,
    })

    const insertRetrievalIndexes = SqlSchema.void({
      Request: RetrievalIndexesRow.insert,
      execute: ({ id, bm25Index, identifierIndex }) => sql`
      INSERT INTO retrieval_indexes (id, bm25_json, identifier_json)
      VALUES (${id}, ${bm25Index}, ${identifierIndex})
    `,
    })

    const insertBaseRef = SqlSchema.void({
      Request: BaseRefRow.insert,
      execute: (row) => sql`
      INSERT INTO base_ref (id, base_id, chunks, files, total_lines, byte_size)
      VALUES (${row.id}, ${row.baseId}, ${row.chunks}, ${row.files}, ${row.totalLines}, ${row.byteSize})
    `,
    })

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

    const selectOwnStatus = SqlSchema.findOne({
      Request: Schema.Void,
      Result: StatusRow,
      execute: () => sql`
      SELECT
        COUNT(*) AS chunks,
        COUNT(DISTINCT file) AS files,
        COALESCE(SUM(end_line - start_line + 1), 0) AS total_lines,
        COALESCE(SUM(length(embedding)), 0) +
          (SELECT COUNT(*) * 12 FROM sparse_terms) +
          (SELECT COUNT(*) * 12 FROM sparse_idf) AS byte_size
      FROM chunks
    `,
    })

    const readMeta = () =>
      local.selectMeta(undefined).pipe(Effect.mapError(asStoreError("read index metadata")))

    /** Read which chunks come from the base, or `null` for an index that stores everything itself. */
    const readOverlay = (meta: IndexMetaRow): Effect.Effect<Overlay | null, StoreError> =>
      Effect.gen(function* () {
        const ref = yield* selectBaseRef(undefined)
        if (Option.isNone(ref)) {
          currentBase = undefined
          return null
        }
        const key = `${ref.value.baseId}:${meta.lastIndex}`
        if (cachedOverlay?.key === key) return cachedOverlay.overlay
        const base = yield* bases.open(ref.value.baseId)
        if (Option.isNone(base)) {
          return yield* new StoreError({
            message: "The base index of this worktree is missing. Re-index to fix.",
          })
        }
        const rows = yield* selectBaseChunks(undefined)
        const overlay = {
          base: base.value,
          ordinals: new Map(rows.map((row) => [row.baseOrdinal, row.ordinal])),
        }
        currentBase = base.value
        cachedOverlay = { key, overlay }
        return overlay
      }).pipe(Effect.mapError(asStoreError("read base index")))

    /** Move rows of the base to their place in this index and drop hidden ones. */
    const fromBase = <K extends string, T extends Readonly<Record<K, number>>>(
      { ordinals }: Overlay,
      rows: readonly T[],
      key: K,
    ): readonly T[] =>
      rows.flatMap((row) => {
        const ordinal = ordinals.get(row[key])
        return ordinal === undefined ? [] : [Object.assign({}, row, { [key]: ordinal })]
      })

    /**
     * Ranked matches of the index and its base. Scores are comparable because both share a
     * contract.
     */
    const mergeRankings = (
      overlay: Overlay | null,
      own: readonly RankedChunk[],
      inherited: readonly RankedChunk[],
    ): readonly RankedChunk[] =>
      overlay === null
        ? own
        : [...own, ...fromBase(overlay, inherited, "chunkIndex")].sort(
            (left, right) => right.score - left.score || left.chunkIndex - right.chunkIndex,
          )

    const requireMeta = (): Effect.Effect<IndexMetaRow, StoreError | NoIndexError> =>
      Effect.gen(function* () {
        const meta = yield* readMeta()
        if (Option.isNone(meta)) {
          return yield* new NoIndexError({ message: "No index found. Run pix index first." })
        }
        return meta.value
      })

    const requireSparseContract = (): Effect.Effect<SparseContract, StoreError | NoIndexError> =>
      Effect.gen(function* () {
        const meta = yield* local
          .selectSparseMeta(undefined)
          .pipe(Effect.mapError(asStoreError("read sparse index metadata")))
        if (Option.isNone(meta)) {
          return yield* new NoIndexError({
            message: "Sparse index data is missing. Re-index to fix.",
          })
        }
        const { id: _id, ...contract } = meta.value
        return contract
      })

    const readChunkMetadata = (
      overlay: Overlay | null,
    ): Effect.Effect<readonly ChunkMetadataRow[], StoreError> =>
      Effect.gen(function* () {
        const own = yield* local.selectChunkMetadata(undefined)
        if (overlay === null) return own
        const inherited = yield* overlay.base.reader.selectChunkMetadata(undefined)
        return [...own, ...fromBase(overlay, inherited, "ordinal")].sort(
          (left, right) => left.ordinal - right.ordinal,
        )
      }).pipe(Effect.mapError(asStoreError("read chunk metadata")))

    const readRetrievalIndexes = (reader = local): Effect.Effect<RetrievalIndexesRow, StoreError> =>
      Effect.gen(function* () {
        const indexes = yield* reader
          .selectRetrievalIndexes(undefined)
          .pipe(Effect.mapError(asStoreError("read retrieval indexes")))
        if (Option.isNone(indexes)) {
          return yield* new StoreError({ message: "Index retrieval data is missing" })
        }
        return indexes.value
      })

    const toEntries = (
      rows: readonly ChunkRow[],
      dims: number,
      sparseRows: readonly SparseTermRow[],
    ): Effect.Effect<readonly ChunkEntry[], VectorDecodeError> =>
      Effect.gen(function* () {
        const termsByOrdinal = new Map<number, SparseTerm[]>()
        for (const row of sparseRows) {
          const terms = termsByOrdinal.get(row.chunkOrdinal) ?? []
          terms.push({ tokenId: row.tokenId, weight: row.weight })
          termsByOrdinal.set(row.chunkOrdinal, terms)
        }
        return yield* Effect.forEach(rows, (row) =>
          row.embedding.length === dims
            ? Effect.succeed({
                index: row.ordinal,
                id: row.id,
                idx: row.idx,
                file: row.file,
                startLine: row.startLine,
                endLine: row.endLine,
                startOffset: row.startOffset,
                endOffset: row.endOffset,
                contentHash: row.contentHash,
                vector: row.embedding,
                sparseVector: { terms: termsByOrdinal.get(row.ordinal) ?? [] },
              })
            : Effect.fail(
                new VectorDecodeError({
                  message: `Invalid vector dimensions for chunk ${row.id}: expected ${dims}, got ${row.embedding.length}`,
                  dtype: "fp32",
                }),
              ),
        )
      })

    const toMetadata = (rows: readonly ChunkMetadataRow[]): readonly ChunkMetadata[] =>
      rows.map((row) => ({
        index: row.ordinal,
        id: row.id,
        idx: row.idx,
        file: row.file,
        startLine: row.startLine,
        endLine: row.endLine,
        startOffset: row.startOffset,
        endOffset: row.endOffset,
        contentHash: row.contentHash,
      }))

    const buildQuantization = (dims: number) =>
      Effect.gen(function* () {
        yield* local.initializeVectors(dims)
        yield* sql`SELECT vector_quantize('chunks', 'embedding', 'qtype=TURBO,qbits=4')`
        yield* sql`UPDATE index_meta SET quantized = 1 WHERE id = 1`
      })

    const removeLegacyIndexFiles = () =>
      Effect.forEach(LEGACY_INDEX_FILES, (path) =>
        Effect.gen(function* () {
          if (yield* fs.exists(path)) yield* fs.remove(path)
        }),
      )

    const persistIndex = <E>(
      input: PersistIndexInput<E>,
    ): Effect.Effect<IndexStats, StoreError | E> =>
      Effect.gen(function* () {
        const config = yield* configStore.readConfig.pipe(
          Effect.mapError(asStoreError("read config for index commit")),
        )
        const model = input.model ?? config.embedder.model
        const previous = yield* readMeta()
        const base =
          currentBase && !isQuantizedOnly(config) && matchesBase(currentBase, input, model)
            ? currentBase
            : undefined
        const baseChunks = new Map(
          base
            ? (yield* base.reader
                .selectChunkMetadata(undefined)
                .pipe(Effect.mapError(asStoreError("read base chunks")))).map((row) => [
                row.id,
                row,
              ])
            : [],
        )
        let ordinal = 0
        let totalLines = 0
        let byteSize = 0
        const seenFiles = new Set<string>()

        const transaction = Effect.gen(function* () {
          yield* sql`DELETE FROM sparse_terms`
          yield* sql`DELETE FROM sparse_idf`
          yield* sql`DELETE FROM sparse_index_meta`
          yield* sql`DELETE FROM index_meta`
          yield* sql`DELETE FROM retrieval_indexes`
          yield* sql`DELETE FROM files`
          yield* sql`DELETE FROM chunks`
          yield* sql`DELETE FROM base_ref`
          yield* sql`DELETE FROM base_chunks`

          yield* Stream.runForEach(input.chunks, (batch) =>
            Effect.forEach(batch, ([chunk, embedding, sparseVector]) =>
              Effect.gen(function* () {
                yield* validateVector(
                  embedding.vector,
                  embedding.dims,
                  embedding.dtype,
                  input.dims,
                  input.dtype,
                )
                const known = baseChunks.get(chunk.id)
                if (known && isSameChunk(known, chunk)) {
                  yield* sql`INSERT INTO base_chunks (ordinal, base_ordinal)
                  VALUES (${ordinal}, ${known.ordinal})`
                } else {
                  yield* insertChunk({ ordinal, ...chunk, embedding: copyVector(embedding.vector) })
                  yield* insertSparseTerms(ordinal, sparseVector)
                }
                ordinal++
                totalLines += chunk.endLine - chunk.startLine + 1
                byteSize += embedding.vector.byteLength + sparseVector.terms.length * 12
                seenFiles.add(chunk.file)
              }),
            ),
          )

          yield* Effect.forEach(input.files, insertFile)
          yield* insertRetrievalIndexes({
            id: 1,
            bm25Index: input.bm25Index,
            identifierIndex: input.identifierIndex,
          })
          yield* insertSparseMeta({ id: 1, ...input.sparseContract })
          if (base) {
            yield* insertBaseRef({
              id: 1,
              baseId: base.id,
              chunks: ordinal,
              files: seenFiles.size,
              totalLines,
              // Same total as an index without a base, whose status counts 12 bytes per weight.
              byteSize: byteSize + input.sparseIdf.length * 12,
            })
          } else {
            yield* insertSparseIdf(input.sparseIdf)
          }
          yield* insertMeta({
            id: 1,
            model,
            dims: input.dims,
            dtype: input.dtype,
            lastIndex: yield* Clock.currentTimeMillis,
            chunkTokens: input.chunkTokens,
            quantized: 0,
            diagnostics: input.diagnostics ?? [],
            devices: input.devices ? yield* input.devices : {},
          })
          const shouldQuantize =
            config.vectorSearch.mode === "turboquant" ||
            (config.vectorSearch.mode === "auto" &&
              ordinal >= config.vectorSearch.turboQuantThreshold)
          if (shouldQuantize && ordinal > 0 && !base) yield* buildQuantization(input.dims)
        })

        yield* sql
          .withTransaction(transaction)
          .pipe(
            Effect.mapError((cause) =>
              isSqlError(cause) || Schema.isSchemaError(cause)
                ? asStoreError("persist index transaction")(cause)
                : cause,
            ),
          )
        yield* removeLegacyIndexFiles().pipe(
          Effect.mapError(asStoreError("remove obsolete flat index files")),
        )
        // Only a new index may become the base. Refreshes would otherwise replace it again and again.
        if (!base && (Option.isNone(previous) || previous.value.model !== model)) {
          yield* bases.publish(sql, model)
        }
        return { chunks: ordinal, files: seenFiles.size, totalLines, byteSize }
      })

    const loadSearchData: Effect.Effect<
      SearchData,
      StoreError | NoIndexError | DtypeMismatchError | VectorDecodeError
    > = Effect.gen(function* () {
      const meta = yield* requireMeta()
      const config = yield* configStore.readConfig.pipe(
        Effect.mapError(asStoreError("read config for search")),
      )
      if (meta.dtype !== config.embedder.dtype) {
        return yield* new DtypeMismatchError({
          message: `Index was built with dtype "${meta.dtype}" but config expects "${config.embedder.dtype}". Re-index to fix.`,
          storedDtype: meta.dtype,
          configDtype: config.embedder.dtype,
        })
      }
      const entries = toMetadata(yield* readChunkMetadata(yield* readOverlay(meta)))
      const indexes = yield* readRetrievalIndexes()
      return {
        entries,
        bm25Index: indexes.bm25Index,
        identifierIndex: indexes.identifierIndex,
        malformedLines: 0,
      }
    })

    const searchDense = (
      embedding: Embedding,
    ): Effect.Effect<readonly RankedChunk[], StoreError | NoIndexError | VectorDecodeError> =>
      Effect.gen(function* () {
        const meta = yield* requireMeta()
        if (embedding.dims !== meta.dims || embedding.vector.length !== meta.dims) {
          return yield* new VectorDecodeError({
            message: `Query vector dimensions do not match index: expected ${meta.dims}, got ${embedding.vector.length}`,
            dtype: "fp32",
          })
        }
        const config = yield* configStore.readConfig.pipe(
          Effect.mapError(asStoreError("read vector search config")),
        )
        const overlay = yield* readOverlay(meta)
        const request = { embedding: copyVector(embedding.vector) }
        const rank = (reader: IndexReader, quantized = false) =>
          (quantized ? reader.quantizedDenseSearch : reader.exactDenseSearch)(request).pipe(
            Effect.map((matches) =>
              matches.map(({ ordinal, distance }) => ({
                chunkIndex: ordinal,
                score: 1 - distance,
              })),
            ),
            Effect.mapError(asStoreError("search vectors")),
          )
        yield* local
          .initializeVectors(meta.dims)
          .pipe(Effect.mapError(asStoreError("initialize vector search")))
        if (overlay !== null) {
          const { reader } = overlay.base
          yield* reader
            .initializeVectors(meta.dims)
            .pipe(Effect.mapError(asStoreError("initialize base vector search")))
          return mergeRankings(overlay, yield* rank(local), yield* rank(reader))
        }

        const status = yield* selectOwnStatus(undefined).pipe(
          Effect.mapError(asStoreError("count vectors for search")),
        )
        const useQuantization =
          config.vectorSearch.mode === "turboquant" ||
          (config.vectorSearch.mode === "auto" &&
            status.chunks >= config.vectorSearch.turboQuantThreshold)
        if (useQuantization && meta.quantized === 0) {
          yield* buildQuantization(meta.dims).pipe(
            Effect.mapError(asStoreError("build TurboQuant index")),
          )
        }
        return yield* rank(local, useQuantization)
      })

    const searchSparse = (
      query: SparseQuery,
    ): Effect.Effect<readonly RankedChunk[], StoreError | NoIndexError> =>
      Effect.gen(function* () {
        const contract = yield* requireSparseContract()
        if (!sparseContractsEqual(contract, query.contract)) {
          return yield* new StoreError({
            message: "Sparse query contract does not match the persisted index. Re-index to fix.",
          })
        }
        if (query.tokenIds.length === 0) return []

        const overlay = yield* readOverlay(yield* requireMeta())
        return yield* Effect.gen(function* () {
          // An index with a base does not repeat the weights, which are the same for both.
          const weights = yield* (overlay?.base.reader ?? local).selectSparseWeights(query.tokenIds)
          const rank = (reader: IndexReader) =>
            Effect.map(reader.sparseSearch(weights), (matches) =>
              matches.map(({ ordinal, score }) => ({ chunkIndex: ordinal, score })),
            )
          return mergeRankings(
            overlay,
            yield* rank(local),
            overlay ? yield* rank(overlay.base.reader) : [],
          )
        }).pipe(Effect.mapError(asStoreError("search sparse index")))
      })

    const readStatusTotals = Effect.gen(function* () {
      const ref = yield* selectBaseRef(undefined)
      if (Option.isNone(ref)) return yield* selectOwnStatus(undefined)
      const { chunks, files, totalLines, byteSize } = ref.value
      return { chunks, files, totalLines, byteSize }
    })

    const readManifest = Effect.gen(function* () {
      const meta = yield* readMeta()
      if (Option.isNone(meta)) return Option.none()
      const sparseMeta = yield* local
        .selectSparseMeta(undefined)
        .pipe(Effect.mapError(asStoreError("read sparse index metadata")))
      if (Option.isNone(sparseMeta)) return Option.none()
      // Without its base the index is incomplete. The next refresh builds it again.
      const overlay = yield* Effect.option(readOverlay(meta.value))
      if (Option.isNone(overlay)) return Option.none()
      const files = yield* local
        .selectFiles(undefined)
        .pipe(Effect.mapError(asStoreError("read file manifest")))
      const { id: _id, ...sparseContract } = sparseMeta.value
      return Option.some({
        meta: toIndexMeta(meta.value),
        files,
        sparseContract,
        overlay: overlay.value,
      })
    })

    const readStatus = (meta: IndexMeta): Effect.Effect<IndexStatus, StoreError> =>
      Effect.gen(function* () {
        const status = yield* readStatusTotals.pipe(
          Effect.mapError(asStoreError("read index status")),
        )
        return {
          ...status,
          model: meta.model,
          lastIndex: meta.lastIndex,
          validationErrors: [],
          diagnostics: meta.diagnostics,
          devices: meta.devices,
        }
      })

    const getFreshStatus: IndexStore["Service"]["getFreshStatus"] = (matches) =>
      sql
        .withTransaction(
          Effect.gen(function* () {
            const manifest = yield* readManifest
            if (Option.isNone(manifest) || !matches(manifest.value)) return Option.none()
            return Option.some(yield* readStatus(manifest.value.meta))
          }),
        )
        .pipe(Effect.mapError(asStoreError("check index freshness")))

    const loadOwnSnapshot: Effect.Effect<Option.Option<IndexSnapshot>, StoreError> = sql
      .withTransaction(
        Effect.gen(function* () {
          const manifest = yield* readManifest
          if (Option.isNone(manifest)) return Option.none()
          const { overlay, ...own } = manifest.value
          let rows = yield* local.selectChunks(undefined)
          let sparseRows = yield* local.selectSparseTerms(undefined)
          if (overlay) {
            const { reader } = overlay.base
            rows = [
              ...rows,
              ...fromBase(overlay, yield* reader.selectChunks(undefined), "ordinal"),
            ].sort((left, right) => left.ordinal - right.ordinal)
            sparseRows = [
              ...sparseRows,
              ...fromBase(overlay, yield* reader.selectSparseTerms(undefined), "chunkOrdinal"),
            ]
          }
          const indexes = yield* readRetrievalIndexes()
          return Option.some({
            ...own,
            entries: yield* toEntries(rows, own.meta.dims, sparseRows),
            bm25Index: indexes.bm25Index,
            identifierIndex: indexes.identifierIndex,
            malformedLines: 0,
            sparseIdf: yield* (overlay?.base.reader ?? local).selectSparseIdf(undefined),
          })
        }),
      )
      .pipe(Effect.mapError(asStoreError("load index snapshot")))

    /** Start the first index of a worktree from the base, so only changed files are processed. */
    const loadBaseSnapshot: Effect.Effect<Option.Option<IndexSnapshot>> = Effect.gen(function* () {
      const config = yield* configStore.readConfig
      const acquired = isQuantizedOnly(config)
        ? Option.none()
        : yield* bases.acquire(denseModelIdentity(config.embedder))
      if (Option.isNone(acquired)) return Option.none()
      const { reader, meta, sparseContract } = acquired.value
      const indexes = yield* readRetrievalIndexes(reader)
      const files = yield* reader.selectFiles(undefined)
      currentBase = acquired.value
      return Option.some({
        meta: toIndexMeta(meta),
        sparseContract,
        // Times belong to another checkout. An impossible one makes the refresh compare content.
        files: files.map(({ file, size, contentHash: hash }) => ({
          file,
          size,
          contentHash: hash,
          mtimeMs: -1,
        })),
        entries: yield* toEntries(
          yield* reader.selectChunks(undefined),
          meta.dims,
          yield* reader.selectSparseTerms(undefined),
        ),
        bm25Index: indexes.bm25Index,
        identifierIndex: indexes.identifierIndex,
        malformedLines: 0,
        sparseIdf: yield* reader.selectSparseIdf(undefined),
      })
    }).pipe(Effect.orElseSucceed(() => Option.none()))

    const loadIndexSnapshot: Effect.Effect<
      Option.Option<IndexSnapshot>,
      StoreError
    > = Effect.flatMap(loadOwnSnapshot, (own) =>
      Option.isSome(own) ? Effect.succeed(own) : loadBaseSnapshot,
    )

    const loadSource = (request: SourceRequest): Effect.Effect<SourceContent, StoreError> =>
      Effect.gen(function* () {
        const source = yield* fs
          .readFileString(request.file)
          .pipe(Effect.mapError(asStoreError(`read selected source ${request.file}`)))
        const text = source.slice(request.startOffset, request.endOffset)
        if (contentHash(text) !== request.contentHash) {
          return yield* new StoreError({
            message: `Source changed since indexing: ${request.file}. Refresh the index and retry.`,
            path: request.file,
          })
        }
        const stripCarriageReturn = (line: string): string => line.replace(/\r$/u, "")
        const lines = source.split("\n")
        const beforeStart = Math.max(0, request.startLine - 1 - request.contextLines)
        const afterEnd = Math.min(lines.length, request.endLine + request.contextLines)
        return {
          text,
          contextBefore:
            lines
              .slice(beforeStart, request.startLine - 1)
              .map(stripCarriageReturn)
              .join("\n") || null,
          contextAfter:
            lines.slice(request.endLine, afterEnd).map(stripCarriageReturn).join("\n") || null,
        }
      })

    const getStatus = Effect.gen(function* () {
      const meta = yield* readMeta()
      if (Option.isNone(meta)) return emptyStatus
      return yield* readStatus(meta.value)
    })

    const reset: Effect.Effect<
      { deletedChunks: boolean; deletedVectors: boolean; freedBytes: number },
      StoreError
    > = Effect.gen(function* () {
      const meta = yield* readMeta()
      if (Option.isNone(meta)) {
        return { deletedChunks: false, deletedVectors: false, freedBytes: 0 }
      }
      const status = yield* readStatusTotals
      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM sparse_terms`
          yield* sql`DELETE FROM sparse_idf`
          yield* sql`DELETE FROM sparse_index_meta`
          yield* sql`DELETE FROM index_meta`
          yield* sql`DELETE FROM retrieval_indexes`
          yield* sql`DELETE FROM files`
          yield* sql`DELETE FROM chunks`
          yield* sql`DELETE FROM base_ref`
          yield* sql`DELETE FROM base_chunks`
        }),
      )
      return {
        deletedChunks: status.chunks > 0,
        deletedVectors: status.chunks > 0,
        freedBytes: status.byteSize,
      }
    }).pipe(Effect.mapError(asStoreError("reset index")))

    return {
      persistIndex,
      loadSearchData,
      searchDense,
      searchSparse,
      loadSource,
      getFreshStatus,
      loadIndexSnapshot,
      getStatus,
      reset,
    } as const
  })

/**
 * SQLite-backed IndexStore adapter without its ConfigStore, FileSystem, or database dependencies.
 * `directory` is the project whose worktree may use a base index. `null` turns base indexes off.
 */
export const sqliteIndexStoreLayer = (directory: string | null) =>
  Layer.effect(IndexStore, make(directory))

/** Adapter that stores every index completely, used by tests and benchmarks. */
export const SqliteIndexStoreBase = sqliteIndexStoreLayer(null)

const projectIndexStoreLayer = Layer.unwrap(Effect.sync(() => sqliteIndexStoreLayer(process.cwd())))

/** Production SQLite-backed IndexStore adapter. */
export const SqliteIndexStoreLive = Layer.provideMerge(
  projectIndexStoreLayer,
  Layer.merge(ConfigStoreLive, SqliteIndexDatabaseLive),
)

/** IndexStore for commands that do not create an index. */
export const ExistingSqliteIndexStoreLive = Layer.provideMerge(
  projectIndexStoreLayer,
  Layer.merge(ConfigStoreLive, ExistingIndexDatabaseLive),
)
