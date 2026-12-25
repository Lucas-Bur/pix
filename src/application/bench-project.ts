import { Clock, Context, Effect, Layer, Random, Stream } from "effect"

import type { BenchChannel, BenchMeasurement, BenchOptions, BenchResult } from "../domain/bench.js"
import type {
  AllConfigErrors,
  AllEmbedderErrors,
  AllProcessorErrors,
  DiskFullError,
} from "../domain/errors.js"
import {
  Chunker,
  ConfigStore,
  ContentExtractor,
  Display,
  Embedder,
  Scanner,
  SparseEmbedder,
} from "../domain/ports.js"
import { getExtension } from "../lib/config/extension.js"
import { mergeConfig } from "../lib/config/validation.js"
import { buildExtensionRegistry } from "../lib/registry.js"
import { createTokenAwareChunking } from "../lib/token-count.js"
import { ensureConfig } from "./ensure-config.js"

type BenchError = AllConfigErrors | AllEmbedderErrors | AllProcessorErrors | DiskFullError

type EmbedBatch = (texts: readonly string[]) => Effect.Effect<unknown, AllEmbedderErrors>

/** Use case: measure how fast this machine embeds chunks of the project. */
export class BenchProject extends Context.Service<
  BenchProject,
  {
    readonly bench: (opts: BenchOptions) => Effect.Effect<BenchResult, BenchError>
    /** Save the fastest batch sizes in the project config. */
    readonly applyResult: (
      result: BenchResult,
    ) => Effect.Effect<void, AllConfigErrors | DiskFullError>
  }
>()("BenchProject") {}

const make = Effect.gen(function* () {
  const configStore = yield* ConfigStore
  const scanner = yield* Scanner
  const chunker = yield* Chunker
  const d = yield* Display
  const extractor = yield* ContentExtractor
  const embedder = yield* Embedder
  const sparseEmbedder = yield* SparseEmbedder

  /** Texts of `count` chunks from random files. Small projects repeat their chunks. */
  const sampleTexts = (count: number) =>
    Effect.gen(function* () {
      const config = yield* ensureConfig(configStore)
      const eff = mergeConfig({}, config)
      const skipped = new Set(eff.skipExtensions)
      const extensions = buildExtensionRegistry(eff.skipExtensions)
      const { files } = yield* scanner.scanFiles(eff.ignoredPaths, eff.ignoreGitignore)
      const known = files.filter(({ path }) => {
        const extension = getExtension(path)
        return !skipped.has(extension) && extensions[extension] !== undefined
      })
      const { maxTokens, countTokens } = createTokenAwareChunking(
        eff.chunkTokens,
        embedder,
        sparseEmbedder,
      )
      const chunks = yield* Stream.fromIterable(yield* Random.shuffle(known)).pipe(
        Stream.mapEffect(
          ({ path }) =>
            Effect.flatMap(extractor.extract(path), ({ text }) =>
              chunker.chunkText(text, path, {
                maxTokens,
                overlapLines: config.overlapLines,
                countTokens,
                onDiagnostic: () => Effect.void,
              }),
            ).pipe(Effect.catchTag("UnreadableFile", () => Effect.succeed([]))),
          { concurrency: eff.concurrency },
        ),
        Stream.flatMap(Stream.fromIterable),
        Stream.take(count),
        Stream.runCollect,
      )
      return chunks.length === 0
        ? []
        : Array.from({ length: count }, (_, index) => chunks[index % chunks.length]!.text)
    })

  const measure = (
    embed: EmbedBatch,
    texts: readonly string[],
    batchSize: number,
    { warmup, measureBatches, timeout }: BenchOptions,
  ): Effect.Effect<BenchMeasurement> => {
    const run = (first: number, count: number) =>
      Effect.forEach(
        Array.from({ length: count }, (_, index) => (first + index) * batchSize),
        (start) => embed(texts.slice(start, start + batchSize)),
        { discard: true },
      )
    return Effect.gen(function* () {
      yield* run(0, warmup)
      const start = yield* Clock.currentTimeNanos
      yield* run(warmup, measureBatches)
      const durationMs = Number((yield* Clock.currentTimeNanos) - start) / 1_000_000
      return {
        batchSize,
        chunksPerSecond: (batchSize * measureBatches * 1000) / Math.max(durationMs, 1),
        batchMs: durationMs / measureBatches,
        error: null,
      }
    }).pipe(
      Effect.timeout(`${timeout} seconds`),
      Effect.catch((error) =>
        Effect.succeed({ batchSize, chunksPerSecond: 0, batchMs: 0, error: error.message }),
      ),
    )
  }

  const benchChannel = (
    label: string,
    embed: EmbedBatch,
    batchSizes: readonly number[],
    texts: readonly string[],
    opts: BenchOptions,
  ): Effect.Effect<BenchChannel> =>
    Effect.gen(function* () {
      const measurements = yield* Effect.forEach(batchSizes, (batchSize) =>
        Effect.andThen(
          d.updateInteractive({ message: `${label} · batch size ${batchSize}`, advanceBy: 1 }),
          measure(embed, texts, batchSize, opts),
        ),
      )
      const best = measurements
        .filter(({ error }) => error === null)
        .reduce<BenchMeasurement | undefined>(
          (fastest, next) =>
            fastest && fastest.chunksPerSecond >= next.chunksPerSecond ? fastest : next,
          undefined,
        )
      return { measurements, batchSize: best?.batchSize ?? null }
    })

  const report = (label: string, { measurements, batchSize }: BenchChannel) =>
    Effect.gen(function* () {
      yield* d.table(
        [label, "chunks/s", "ms per batch", "status"],
        measurements.map((entry) => [
          String(entry.batchSize),
          entry.error === null ? entry.chunksPerSecond.toFixed(1) : "-",
          entry.error === null ? entry.batchMs.toFixed(0) : "-",
          entry.error ?? "ok",
        ]),
      )
      yield* batchSize === null
        ? d.log(`${label}: no measurement succeeded`, "warn")
        : d.log(`${label}: batch size ${batchSize} is the fastest`, "success")
    })

  const bench = (opts: BenchOptions): Effect.Effect<BenchResult, BenchError> =>
    Effect.gen(function* () {
      const largest = Math.max(...opts.batchSizes, ...opts.sparseBatchSizes)
      const texts = yield* d.spinner(
        `Preparing chunks and starting ${embedder.limits.model}...`,
        sampleTexts((opts.warmup + opts.measureBatches) * largest),
      )
      if (texts.length === 0) {
        yield* d.log("Found no files to measure", "warn")
        const empty = { measurements: [], batchSize: null }
        return { dense: empty, sparse: empty }
      }
      // The first call starts the server, which belongs neither to a measurement nor its timeout.
      yield* sparseEmbedder.batch(texts.slice(0, 1))
      const result = yield* d.progress(
        {
          message: "Measuring...",
          max: opts.batchSizes.length + opts.sparseBatchSizes.length,
          stopMessage: "Benchmark complete",
        },
        Effect.all({
          dense: benchChannel("Dense", embedder.batch, opts.batchSizes, texts, opts),
          sparse: benchChannel("Sparse", sparseEmbedder.batch, opts.sparseBatchSizes, texts, opts),
        }),
      )
      yield* report("Dense", result.dense)
      yield* report("Sparse", result.sparse)
      return result
    })

  const applyResult = ({ dense, sparse }: BenchResult) =>
    Effect.gen(function* () {
      const { embedder, sparseEmbedder, ...config } = yield* configStore.readConfig
      const batchSize = dense.batchSize ?? embedder.batchSize
      const sparseBatchSize = sparse.batchSize ?? sparseEmbedder.batchSize
      yield* configStore.writeConfig({
        ...config,
        embedder: { ...embedder, batchSize },
        sparseEmbedder: { ...sparseEmbedder, batchSize: sparseBatchSize },
      })
      yield* d.log(
        `Saved batch sizes ${batchSize} (Dense) and ${sparseBatchSize} (Sparse) to .pix/config.json`,
        "success",
      )
    })

  return { bench, applyResult }
})

/** Live layer of the benchmark use case. */
export const BenchProjectLive = Layer.effect(BenchProject, make)
