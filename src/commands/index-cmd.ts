import { Effect, Option } from "effect"
import { Command, Flag } from "effect/cli"

import { runIndex } from "../application/run-index.js"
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
      ...(result.missingParsers.length > 0 && { missingParsers: result.missingParsers }),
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
    Flag.withDescription(
      "Chunks embedded in one batch (default: embedder.batchSize in .pix/config.json), see pix bench",
    ),
    Flag.optional,
  ),
  chunkTokens: Flag.Int("chunk-tokens").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withAlias("t"),
    Flag.withMetavar("TOKENS"),
    Flag.withDescription(
      "Maximum tokens in one chunk (default: chunkTokens in .pix/config.json, or the limit of the models)",
    ),
    Flag.optional,
  ),
  chunkConcurrency: Flag.Int("chunk-concurrency").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withAlias("c"),
    Flag.withMetavar("COUNT"),
    Flag.withDescription(
      "Files read and split at the same time (default: chunkConcurrency in .pix/config.json)",
    ),
    Flag.optional,
  ),
  skipExtension: Flag.String("skip-extension").pipe(
    Flag.withAlias("s"),
    Flag.withMetavar("EXTENSION"),
    Flag.withDescription("Leave out files with this extension, such as .csv; may be repeated"),
    Flag.atLeast(0),
  ),
  ignorePath: Flag.String("ignore-path").pipe(
    Flag.withMetavar("PATTERN"),
    Flag.withDescription("Leave out files that match a gitignore-style pattern; may be repeated"),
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
    "Read new and changed files into the index without searching. pix query does the same first, so this is only needed ahead of time, for example after cloning. The flags apply to this run only: the next pix query follows .pix/config.json again and also adds the files that a flag left out",
  ),
  Command.withShortDescription("Refresh the local semantic index"),
  Command.withExamples([
    {
      command: "pix index",
      description: "Refresh the index ahead of the first search",
    },
    {
      command: 'pix index --ignore-path "generated/"',
      description: "Leave out more files in this run",
    },
    {
      command: 'pix index --include "*.md"',
      description: "Refresh only the Markdown files and keep the rest as indexed before",
    },
  ]),
)
