import { Array, Context, Effect, Layer, Option } from "effect"

import { activeReranker, denseModelIdentity, type Config } from "../domain/config.js"
import {
  ModelMismatchError,
  NoIndexError,
  type AllConfigErrors,
  type AllEmbedderErrors,
  type AllStoreErrors,
  type VectorDecodeError,
} from "../domain/errors.js"
import {
  ConfigStore,
  ContentExtractor,
  Embedder,
  IdentifierExtractor,
  IndexStore,
  Reranker,
  SparseEmbedder,
} from "../domain/ports.js"
import type {
  ChunkMetadata,
  RankedChunk,
  SearchData,
  SearchOptions,
  SearchResponse,
} from "../domain/ports.js"
import type { EnclosingDeclaration, ProjectSearchResult } from "../domain/query.js"
import {
  CHANNEL_NAMES,
  FILE_SIGNAL_NAMES,
  type EvidenceRouterConfig,
  PRODUCTION_ROUTER_CONFIG,
  type ChannelRankings,
  type FileRankings,
  type RankingWeights,
} from "../domain/retrieval.js"
import { buildChunkValidationErrors } from "../lib/config/validation.js"
import { contentHash } from "../lib/content-hash.js"
import { checkDenseSettings } from "../lib/dense-settings.js"
import { pathMatcher } from "../lib/path-filter.js"
import { rankBm25 } from "../lib/retrieval/bm25.js"
import { rankCamelCase } from "../lib/retrieval/camelcase.js"
import { rankCoverage } from "../lib/retrieval/coverage.js"
import {
  buildQueryTermCoverage,
  productionWeights,
  querySignals,
} from "../lib/retrieval/evidence-router.js"
import { fuseWithFiles } from "../lib/retrieval/fuse-with-files.js"
import { groupByFile } from "../lib/retrieval/group-by-file.js"
import { rankIdentity } from "../lib/retrieval/identity.js"
import { rankImportNames } from "../lib/retrieval/import-names.js"
import { applyPathWeights, pathWeightsFor } from "../lib/retrieval/path-weights.js"

interface RankedResult extends Omit<ProjectSearchResult, "rank" | "pathWeight"> {
  readonly startOffset: number
  readonly endOffset: number
  readonly contentHash: string
}

/** Result before it is ranked. Its `score` is the fused one, which only decides the order. */
interface FusedResult extends RankedResult {
  /** Cosine similarity to the query, or 0 if it is not positive. Users see it as `score`. */
  readonly similarity: number
}

/**
 * Apply `--ignore` and `--only` path filters to ranked search results. Both filters are deny/allow
 * lists with gitignore-style patterns; `ignorePaths` removes matches, `onlyPaths` keeps only
 * matches. When both are active, a result must survive `ignorePaths` AND pass `onlyPaths`. When
 * neither is set, the input is returned unchanged (as a fresh array — never the same reference).
 */
export const filterResults = <T extends Pick<ProjectSearchResult, "file">>(
  results: readonly T[],
  options: SearchOptions | undefined,
): T[] => {
  const isIgnored = pathMatcher(options?.ignorePaths)
  const isSelected = pathMatcher(options?.onlyPaths)
  return results.filter(({ file }) => !isIgnored?.(file) && (isSelected?.(file) ?? true))
}

const fuseResults = (
  rankings: ChannelRankings,
  weights: RankingWeights,
  config: EvidenceRouterConfig,
  coverage: readonly RankedChunk[],
  fileRankings: FileRankings,
  entryMap: Map<number, ChunkMetadata>,
): FusedResult[] => {
  const channels = new Map<number, RankedResult["channels"]>()
  for (const channel of CHANNEL_NAMES) {
    for (const { chunkIndex, score } of rankings[channel].slice(0, config.candidateDepth)) {
      channels.set(chunkIndex, { ...channels.get(chunkIndex), [channel]: score })
    }
  }
  for (const { chunkIndex, score } of coverage.slice(0, config.candidateDepth)) {
    channels.set(chunkIndex, { ...channels.get(chunkIndex), coverage: score })
  }
  const fileScores = new Map<string, RankedResult["channels"]>()
  for (const signal of FILE_SIGNAL_NAMES) {
    for (const { file, score } of fileRankings[signal]) {
      fileScores.set(file, { ...fileScores.get(file), [signal]: score })
    }
  }
  // The complete ranking, because a chunk can be found by its words and be no Dense candidate.
  const similarities = new Map(rankings.dense.map(({ chunkIndex, score }) => [chunkIndex, score]))
  const results: FusedResult[] = []
  const fused = fuseWithFiles(rankings, weights, config, {
    coverage,
    rankings: fileRankings,
    fileOf: (chunkIndex) => entryMap.get(chunkIndex)?.file,
  })
  for (const { chunkIndex, score } of fused) {
    const entry = entryMap.get(chunkIndex)
    if (!entry) continue
    results.push({
      score,
      channels: { ...channels.get(chunkIndex), ...fileScores.get(entry.file) },
      similarity: similarities.get(chunkIndex) ?? 0,
      file: entry.file,
      startLine: entry.startLine,
      endLine: entry.endLine,
      startOffset: entry.startOffset,
      endOffset: entry.endOffset,
      contentHash: entry.contentHash,
      ...(entry.page !== undefined && { page: entry.page }),
      text: null,
      contextBefore: null,
      contextAfter: null,
    })
  }
  return results
}

export class QueryProject extends Context.Service<
  QueryProject,
  {
    /**
     * Start the configured llama.cpp models concurrently. Failures are left to the query, which
     * reports them when it needs the model.
     */
    readonly prepareModels: Effect.Effect<void>
    readonly queryProject: (
      queryText: string,
      options?: SearchOptions,
    ) => Effect.Effect<
      SearchResponse,
      | AllConfigErrors
      | AllEmbedderErrors
      | AllStoreErrors
      | NoIndexError
      | VectorDecodeError
      | ModelMismatchError
    >
  }
>()("QueryProject") {}

const make = Effect.gen(function* () {
  const embedder = yield* Embedder
  const sparseEmbedder = yield* SparseEmbedder
  const store = yield* IndexStore
  const configStore = yield* ConfigStore
  const reranker = yield* Reranker
  const contentExtractor = yield* ContentExtractor
  const identifierExtractor = yield* IdentifierExtractor

  const prepareModels = Effect.gen(function* () {
    const settings = activeReranker(yield* configStore.readConfig)
    yield* Effect.all(
      [
        Effect.ignore(embedder.prepare ?? Effect.void),
        settings ? Effect.ignore(reranker.prepare(settings)) : Effect.void,
      ],
      { concurrency: 2, discard: true },
    )
  }).pipe(Effect.ignore)

  const loadSource = (result: RankedResult, contextLines: number) =>
    store.loadSource({
      file: result.file,
      startLine: result.startLine,
      endLine: result.endLine,
      startOffset: result.startOffset,
      endOffset: result.endOffset,
      contentHash: result.contentHash,
      page: result.page,
      contextLines,
    })

  /**
   * Add the declaration around each result that is only a part of one. Each file is parsed once. A
   * file that changed since indexing or cannot be read gets none, because the lines may be wrong. A
   * PDF has no declarations.
   */
  const addDeclarations = <T extends RankedResult>(results: readonly T[]) =>
    Effect.gen(function* () {
      const declarations = new Map<T, EnclosingDeclaration>()
      yield* Effect.forEach(
        Object.entries(
          Array.groupBy(
            results.filter(({ page }) => page === undefined),
            ({ file }) => file,
          ),
        ),
        ([file, matches]) =>
          Effect.gen(function* () {
            const { text } = yield* contentExtractor.extract(file)
            const current = matches.filter(
              (match) =>
                contentHash(text.slice(match.startOffset, match.endOffset)) === match.contentHash,
            )
            const found = yield* identifierExtractor.enclosingDeclarations(file, text, current)
            for (const [index, declaration] of found.entries()) {
              if (Option.isSome(declaration)) declarations.set(current[index]!, declaration.value)
            }
          }).pipe(Effect.ignore),
        { discard: true },
      )
      return results.map((result) => {
        const within = declarations.get(result)
        return within ? { ...result, within } : result
      })
    })

  /** Read the settings of a query and check that the index was built with the same Dense model. */
  const readQueryConfig = Effect.gen(function* () {
    const status = yield* store.getStatus
    if (status.model === "") {
      return yield* new NoIndexError({ message: "No index found. Run pix index first." })
    }
    const config = yield* configStore.readConfig
    yield* checkDenseSettings(config.embedder, embedder.settingsIdentity)
    const denseModel = denseModelIdentity(config.embedder)
    if (denseModel !== status.model) {
      return yield* new ModelMismatchError({ configModel: denseModel, indexModel: status.model })
    }
    return { config, dense: { model: config.embedder.model, identity: denseModel } }
  })

  /** Rank all chunks by every channel and fuse the rankings, best first. */
  const rankChunks = (queryText: string, data: SearchData) =>
    Effect.gen(function* () {
      const { entries, bm25Index, identifierIndex, importNames } = data
      const [embedding, sparseQuery] = yield* Effect.all(
        [embedder.embed(queryText), sparseEmbedder.tokenizeQuery(queryText)],
        { concurrency: 2 },
      )
      const [dense, sparse, fileStart] = yield* Effect.all(
        [
          store.searchDense(embedding),
          store.searchSparse(sparseQuery),
          store.searchFiles(embedding, PRODUCTION_ROUTER_CONFIG.candidateDepth),
        ],
        { concurrency: 3 },
      )
      const rankings = {
        identity: rankIdentity(queryText, identifierIndex),
        camelcase: rankCamelCase(queryText, identifierIndex),
        bm25: rankBm25(queryText, bm25Index),
        dense,
        sparse,
      }
      if (Object.values(rankings).every((list) => list.length === 0))
        return { weights: undefined, results: [] }
      const weights = productionWeights(
        querySignals(queryText, buildQueryTermCoverage(queryText, bm25Index, identifierIndex)),
      )
      const results = fuseResults(
        rankings,
        weights,
        PRODUCTION_ROUTER_CONFIG,
        rankCoverage(queryText, bm25Index, entries),
        { importNames: rankImportNames(queryText, importNames), fileStart },
        new Map(entries.map((entry) => [entry.index, entry])),
      )
      return { weights, results }
    })

  /** Put the first candidates in the order of the reranker. The others stay behind them. */
  const rerank = <T extends RankedResult>(
    settings: NonNullable<Config["reranker"]>,
    queryText: string,
    results: readonly T[],
  ) =>
    Effect.gen(function* () {
      const shortlist = results.slice(0, settings.candidates)
      const sources = yield* Effect.forEach(shortlist, (result) => loadSource(result, 0))
      const available = sources.flatMap(({ text }, index) =>
        text === null ? [] : [{ text, result: shortlist[index]! }],
      )
      // A single match needs its score as well, to be comparable to matches of other projects.
      if (available.length === 0) return results
      const order = yield* reranker.rank(
        settings,
        queryText,
        available.map(({ text }) => text),
      )
      let next = 0
      return [
        ...shortlist.map((result, index) => {
          if (sources[index]?.text === null) return result
          const { index: candidate, score: rerankScore } = order[next++]!
          return { ...available[candidate]!.result, rerankScore }
        }),
        ...results.slice(shortlist.length),
      ]
    })

  const queryProject = (queryText: string, options?: SearchOptions) =>
    Effect.gen(function* () {
      const { config, dense } = yield* readQueryConfig
      const data = yield* store.loadSearchData
      const validationErrors = buildChunkValidationErrors(data.malformedLines)
      if (data.entries.length === 0) return { dense, results: [], validationErrors }

      const { weights, results } = yield* rankChunks(queryText, data)
      const weighted = applyPathWeights(
        filterResults(results, options),
        pathWeightsFor(queryText, config),
      ).map(({ similarity, ...result }) => ({ ...result, score: similarity }))
      const settings = activeReranker(config)
      const ranked = settings ? yield* rerank(settings, queryText, weighted) : weighted

      const topK = Math.max(0, Math.floor(options?.topK ?? ranked.length))
      const located = yield* addDeclarations(
        options?.groupByFile ? groupByFile(ranked, topK) : ranked.slice(0, topK),
      )
      const hydrated = options?.noContent
        ? located
        : yield* Effect.forEach(located, (result) =>
            loadSource(result, options?.contextLines ?? 0).pipe(
              Effect.map((source) => ({ ...result, ...source })),
            ),
          )
      return {
        dense,
        ...(weights && { weights }),
        results: hydrated.map((result, index) => ({ ...result, rank: index + 1 })),
        validationErrors,
      }
    })

  return { prepareModels, queryProject } as const
})

export const QueryProjectLive = Layer.effect(QueryProject, make)
