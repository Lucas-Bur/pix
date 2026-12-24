import { Effect, Option } from "effect"
import { Command, Flag } from "effect/cli"

import { runIndex } from "../application/run-index.js"
import { missingParsers } from "../domain/diagnostics.js"
import type { IndexRequest, IndexResponse } from "../domain/index.js"
import { PositiveIntSchema } from "../domain/numeric.js"
import { Display } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"
import { formatExcludedRepositories } from "../lib/formatting/repositories.js"
import { onlyPathFlag } from "./query-options.js"

type IndexCommandInput = Command.Command.Config.Infer<typeof indexCommandConfig>

const buildIndexOptions = (args: IndexCommandInput): IndexRequest => {
  const cliSkipExtensions = args.skipExtension
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
  const cliIgnorePaths = args.ignorePath
    .map((value) => value.trim())
    .filter((value) => value.length > 0)

  return {
    batchSize: Option.getOrUndefined(args.batchSize),
    chunkTokens: Option.getOrUndefined(args.chunkTokens),
    chunkConcurrency: Option.getOrUndefined(args.chunkConcurrency),
    skipExtensions: cliSkipExtensions,
    ignorePaths: cliIgnorePaths,
    onlyPaths: args.onlyPath,
    ignoreGitignore: args.ignoreGitignore,
  }
}

const emitIndexResult = (d: typeof Display.Service, result: IndexResponse): Effect.Effect<void> =>
  Effect.gen(function* () {
    const missing = missingParsers(result.diagnostics)
    yield* d.json({
      chunks: result.status.chunks,
      files: result.status.files,
      totalLines: result.status.totalLines,
      byteSize: result.status.byteSize,
      durationMs: result.durationMs,
      ...(result.timings && { timings: result.timings }),
      refresh: result.refresh,
      cacheHits: result.cacheHits,
      cacheMisses: result.cacheMisses,
      reusedFiles: result.reusedFiles,
      processedFiles: result.processedFiles,
      diagnostics: result.diagnostics,
      devices: result.devices,
      ...(missing.length > 0 && { missingParsers: missing }),
      ...(result.excludedRepositories.length > 0 && {
        excludedRepositories: result.excludedRepositories,
      }),
    })
    yield* Effect.forEach(formatExcludedRepositories(result.excludedRepositories), (line) =>
      d.log(line, "info"),
    )

    if (result.status.chunks === 0) {
      yield* d.log("No chunks to index.", "warn")
    }
  })

const indexCommandConfig = {
  batchSize: Flag.Int("batch-size").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withAlias("b"),
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Number of chunks embedded in one batch"),
    Flag.optional,
  ),
  chunkTokens: Flag.Int("chunk-tokens").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withAlias("t"),
    Flag.withMetavar("TOKENS"),
    Flag.withDescription("Maximum composite tokens in one source chunk"),
    Flag.optional,
  ),
  chunkConcurrency: Flag.Int("chunk-concurrency").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withAlias("c"),
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Maximum chunks processed concurrently"),
    Flag.optional,
  ),
  skipExtension: Flag.String("skip-extension").pipe(
    Flag.withAlias("s"),
    Flag.withMetavar("EXTENSION"),
    Flag.withDescription("File extension to skip, including its leading dot; may be repeated"),
    Flag.atLeast(0),
  ),
  ignorePath: Flag.String("ignore-path").pipe(
    Flag.withMetavar("PATTERN"),
    Flag.withDescription("Exclude a gitignore-style path pattern; may be repeated"),
    Flag.atLeast(0),
  ),
  onlyPath: onlyPathFlag(
    "Refresh only files that match a gitignore-style pattern such as *.md and keep the rest of the index; may be repeated",
  ),
  ignoreGitignore: Flag.Boolean("ignore-gitignore").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Index files even when excluded by .gitignore or .git/info/exclude"),
  ),
}

export const indexCommand = Command.make("index", indexCommandConfig, (input) =>
  Effect.gen(function* () {
    const d = yield* Display
    const result = yield* d.spinner("Indexing project...", runIndex(buildIndexOptions(input)))

    yield* emitIndexResult(d, result)
  }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Scan project files, update changed chunks, and persist Dense and Sparse retrieval data",
  ),
  Command.withShortDescription("Refresh the local semantic index"),
  Command.withExamples([
    {
      command: 'pix index --ignore-path "dist/**"',
      description: "Refresh while excluding an additional path pattern",
    },
  ]),
)
