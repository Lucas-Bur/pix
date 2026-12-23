import { readFile } from "node:fs/promises"
import path from "node:path"

import { Effect } from "effect"

import type { Chunk } from "../../../src/domain/chunk.js"
import { DEFAULT_CONFIG } from "../../../src/domain/config.js"
import type { ImportNameIndex } from "../../../src/domain/import-names.js"
import {
  IdentifierExtractor,
  type Bm25Index,
  type ChunkingOptions,
} from "../../../src/domain/ports.js"
import { getExtension } from "../../../src/lib/config/extension.js"
import { buildExtensionRegistry } from "../../../src/lib/registry.js"
import { buildBm25Index } from "../../../src/lib/retrieval/bm25.js"
import {
  buildIdentifierIndex,
  joinFileIdentifiers,
} from "../../../src/lib/retrieval/identifier-index.js"
import { buildImportNameIndex } from "../../../src/lib/retrieval/import-names.js"
import { chunkTextWithRegistry } from "../../../src/services/chunker.js"
import { IdentifierExtractorLive } from "../../../src/services/identifier-extractor.js"
import type { ChunkIdentifiers } from "../evaluation/metrics.js"
import type { BenchmarkManifest } from "./manifest.js"
import { listCorpusFiles, listRepositoryFiles } from "./repository.js"

/** Query-independent indexes and source chunks prepared once per repository. */
export interface PreparedCorpus {
  readonly chunks: readonly Chunk[]
  readonly bm25Index: Bm25Index
  readonly identifierIndex: ReturnType<typeof buildIdentifierIndex>
  /** Names under which files are imported anywhere in the repository, as after `pix index`. */
  readonly importNames: ImportNameIndex
  readonly identifiersByChunk: ChunkIdentifiers
  readonly preparationDurationMs: number
}

/** Prepare real pix chunks and lexical indexes from one pinned repository checkout. */
export const prepareCorpus = (
  repositoryPath: string,
  manifest: BenchmarkManifest,
  chunkingOptions: ChunkingOptions,
): Effect.Effect<PreparedCorpus, Error> =>
  Effect.gen(function* () {
    const startedAt = performance.now()
    const registry = buildExtensionRegistry(DEFAULT_CONFIG.skipExtensions)
    const files = yield* listCorpusFiles(repositoryPath, manifest)
    const { extractIdentifiers, extractModule } = yield* IdentifierExtractor
    const read = (file: string) =>
      Effect.tryPromise({
        try: () => readFile(path.join(repositoryPath, ...file.split("/")), "utf8"),
        catch: (cause) => new Error(`Could not read benchmark source ${file}`, { cause }),
      })
    const preparedFiles = yield* Effect.forEach(
      files,
      (file) =>
        Effect.gen(function* () {
          const text = yield* read(file)
          const chunks = yield* chunkTextWithRegistry(text, file, registry, chunkingOptions)
          return { chunks, identifiers: yield* extractIdentifiers(file, text, chunks) }
        }),
      { concurrency: DEFAULT_CONFIG.chunkConcurrency },
    )
    // A corpus is a part of its repository, but its files are also imported from outside of it.
    const modules = yield* Effect.forEach(
      (yield* listRepositoryFiles(repositoryPath)).filter((file) => registry[getExtension(file)]),
      (file) =>
        read(file).pipe(
          Effect.orElseSucceed(() => ""),
          Effect.flatMap((text) => extractModule(file, text)),
          Effect.map((module) => ({ file, module })),
        ),
    )
    const chunks = preparedFiles.flatMap((file) => file.chunks)
    const identifiers = joinFileIdentifiers(preparedFiles)
    const identifiersByChunk = new Map<number, Set<string>>()
    for (const { name, chunkIndex } of identifiers) {
      const names = identifiersByChunk.get(chunkIndex) ?? new Set()
      identifiersByChunk.set(chunkIndex, names.add(name.toLowerCase()))
    }

    return {
      chunks,
      bm25Index: buildBm25Index(chunks.map((chunk, index) => ({ index, text: chunk.text }))),
      identifierIndex: buildIdentifierIndex(identifiers),
      importNames: buildImportNameIndex(modules),
      identifiersByChunk,
      preparationDurationMs: performance.now() - startedAt,
    }
  }).pipe(Effect.provide(IdentifierExtractorLive))
