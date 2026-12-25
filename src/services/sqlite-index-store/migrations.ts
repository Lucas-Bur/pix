import { SqliteMigrator } from "@effect/sql-sqlite-node"
import { FileSystem } from "effect"
import { Migrator } from "effect/sql"

import initialIndex from "./migrations/001_initial-index.js"
import sparseIndex from "./migrations/002_sparse-index.js"
import sparseEmbeddingCache from "./migrations/003_sparse-embedding-cache.js"
import indexDiagnostics from "./migrations/004-index-diagnostics.js"
import indexChunkTokens from "./migrations/005-index-chunk-tokens.js"
import indexDevices from "./migrations/006-index-devices.js"
import relativePaths from "./migrations/007-relative-paths.js"
import sharedEmbeddingCache from "./migrations/008-shared-embedding-cache.js"
import baseIndex from "./migrations/009-base-index.js"
import dropDtype from "./migrations/010-drop-dtype.js"
import contentVersion from "./migrations/011-content-version.js"
import importNames from "./migrations/012-import-names.js"
import fileVectors from "./migrations/013-file-vectors.js"
import pdfPages from "./migrations/014-pdf-pages.js"

/** Index database of the current project. */
export const INDEX_PATH = ".pix/index.db"

const migrations = {
  "001_initial_index": initialIndex,
  "002_sparse_index": sparseIndex,
  "003_sparse_embedding_cache": sparseEmbeddingCache,
  "004_index_diagnostics": indexDiagnostics,
  "005_index_chunk_tokens": indexChunkTokens,
  "006_index_devices": indexDevices,
  "007_relative_paths": relativePaths,
  "008_shared_embedding_cache": sharedEmbeddingCache,
  "009_base_index": baseIndex,
  "010_drop_dtype": dropDtype,
  "011_content_version": contentVersion,
  "012_import_names": importNames,
  "013_file_vectors": fileVectors,
  "014_pdf_pages": pdfPages,
} as const

/** Number of the last migration. Databases with another number cannot be read together. */
export const INDEX_SCHEMA_VERSION = Object.keys(migrations).length

const loader: Migrator.Loader<FileSystem.FileSystem> = SqliteMigrator.fromRecord(migrations)

/** Layer that applies all pending index database migrations. */
export const IndexMigratorLive = SqliteMigrator.layer({
  loader,
  table: "pix_migrations",
})
