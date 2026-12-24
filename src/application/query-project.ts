import { Array, Context, Effect, Layer, Option } from "effect"

import { activeReranker, denseModelIdentity } from "../domain/config.js"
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
import type { ChunkMetadata, SearchOptions, SearchResponse } from "../domain/ports.js"
import type { EnclosingDeclaration, ProjectSearchResult } from "../domain/query.js"
import {
  CHANNEL_NAMES,
  FILE_SIGNAL_NAMES,
  type EvidenceRouterConfig,
  PRODUCTION_ROUTER_CONFIG,
  type ChannelRankings,
  type FileRankings,
} from "../domain/retrieval.js"
import { buildChunkValidationErrors } from "../lib/config/validation.js"
import { contentHash } from "../lib/content-hash.js"
import { checkDenseSettings } from "../lib/dense-settings.js"
import { pathMatcher } from "../lib/path-filter.js"
import { rankBm25 } from "../lib/retrieval/bm25.js"
import { rankCamelCase } from "../lib/retrieval/camelcase.js"
import {
  buildQueryTermCoverage,
  buildRoutingEvidence,
  learnedWeightFactors,
  type RoutingEvidence,
} from "../lib/retrieval/evidence-router.js"
import { groupByFile } from "../lib/retrieval/group-by-file.js"
import { rankIdentity } from "../lib/retrieval/identity.js"
import { rankImportNames } from "../lib/retrieval/import-names.js"
import { applyPathWeights } from "../lib/retrieval/path-weights.js"
import { routeAndFuse } from "../lib/retrieval/route-and-fuse.js"

interface RankedResult extends Omit<ProjectSearchResult, "rank" | "pathWeight"> {
  readonly startOffset: number
  readonly endOffset: number
  readonly contentHash: string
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
  evidence: RoutingEvidence,
  config: EvidenceRouterConfig,
  fileRankings: FileRankings,
  entryMap: Map<number, ChunkMetadata>,
): RankedResult[] => {
  const channels = new Map<number, RankedResult["channels"]>()
  for (const channel of CHANNEL_NAMES) {
    for (const { chunkIndex, score } of rankings[channel].slice(0, config.candidateDepth)) {
      channels.set(chunkIndex, { ...channels.get(chunkIndex), [channel]: score })
    }
  }
  const fileScores = new Map<string, RankedResult["channels"]>()
  for (const signal of FILE_SIGNAL_NAMES) {
    for (const { file, score } of fileRankings[signal]) {
      fileScores.set(file, { ...fileScores.get(file), [signal]: score })
    }
  }
  const results: RankedResult[] = []
  const fused = routeAndFuse(
    rankings,
    evidence,
    config,
    { rankings: fileRankings, fileOf: (chunkIndex) => entryMap.get(chunkIndex)?.file },
    learnedWeightFactors(evidence),
  )
  for (const { chunkIndex, score } of fused) {
    const entry = entryMap.get(chunkIndex)
    if (!entry) continue
    results.push({
      score,
      channels: { ...channels.get(chunkIndex), ...fileScores.get(entry.file) },
      file: entry.file,
      startLine: entry.startLine,
      endLine: entry.endLine,
      startOffset: entry.startOffset,
      endOffset: entry.endOffset,
      contentHash: entry.contentHash,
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
      contextLines,
    })

  /**
   * Add the declaration around each result that is only a part of one. Each file is parsed once. A
   * file that changed since indexing or cannot be read gets none, because the lines may be wrong.
   */
  const addDeclarations = <T extends RankedResult>(results: readonly T[]) =>
    Effect.gen(function* () {
      const declarations = new Map<T, EnclosingDeclaration>()
      yield* Effect.forEach(
        Object.entries(Array.groupBy(results, ({ file }) => file)),
        ([file, matches]) =>
          Effect.gen(function* () {
            const text = yield* contentExtractor.extract(file)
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

  const queryProject = (
    queryText: string,
    options?: SearchOptions,
  ): Effect.Effect<
    SearchResponse,
    | AllConfigErrors
    | AllEmbedderErrors
    | AllStoreErrors
    | NoIndexError
    | VectorDecodeError
    | ModelMismatchError
  > =>
    Effect.gen(function* () {
      const status = yield* store.getStatus
      if (status.model === "") {
        return yield* new NoIndexError({ message: "No index found. Run pix index first." })
      }
      const config = yield* configStore.readConfig
      yield* checkDenseSettings(config.embedder, embedder.settingsIdentity)
      const denseModel = denseModelIdentity(config.embedder)
      if (denseModel !== status.model) {
        return yield* new ModelMismatchError({
          configModel: denseModel,
          indexModel: status.model,
        })
      }
      const dense = { model: config.embedder.model, identity: denseModel }
      const { entries, bm25Index, identifierIndex, importNames, malformedLines } =
        yield* store.loadSearchData
      if (entries.length === 0) {
        return {
          dense,
          results: [],
          validationErrors: buildChunkValidationErrors(malformedLines),
        }
      }
      const [embedding, sparseQuery] = yield* Effect.all(
        [embedder.embed(queryText), sparseEmbedder.tokenizeQuery(queryText)],
        { concurrency: 2 },
      )

      const lexicalRanks = rankBm25(queryText, bm25Index)
      const [denseRanks, sparseRanks, fileStart] = yield* Effect.all(
        [
          store.searchDense(embedding),
          store.searchSparse(sparseQuery),
          store.searchFiles(embedding, PRODUCTION_ROUTER_CONFIG.candidateDepth),
        ],
        { concurrency: 3 },
      )
      const identityRanks = rankIdentity(queryText, identifierIndex)
      const camelcaseRanks = rankCamelCase(queryText, identifierIndex)

      const entryMap = new Map(entries.map((e) => [e.index, e]))
      // Only pass channels that produced hits -- otherwise their weight still
      // gets included in the sum that normalizes the score, and absent channels
      // would lower it even when BM25 + Dense had strong matches.
      const rankings = {
        identity: identityRanks,
        camelcase: camelcaseRanks,
        bm25: lexicalRanks,
        dense: denseRanks,
        sparse: sparseRanks,
      }
      const evidence = buildRoutingEvidence(
        queryText,
        rankings,
        buildQueryTermCoverage(queryText, bm25Index, identifierIndex),
      )
      const results = Object.values(rankings).some((list) => list.length > 0)
        ? fuseResults(
            rankings,
            evidence,
            PRODUCTION_ROUTER_CONFIG,
            { importNames: rankImportNames(queryText, importNames), fileStart },
            entryMap,
          )
        : []
      const weighted = applyPathWeights(filterResults(results, options), config.pathWeights)

      const settings = activeReranker(config)
      const ranked = yield* Effect.gen(function* () {
        if (!settings) return weighted
        const shortlist = weighted.slice(0, settings.candidates)
        const sources = yield* Effect.forEach(shortlist, (result) => loadSource(result, 0))
        const available = sources.flatMap(({ text }, index) =>
          text === null ? [] : [{ text, result: shortlist[index]! }],
        )
        // A single match needs its score as well, to be comparable to matches of other projects.
        if (available.length === 0) return weighted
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
          ...weighted.slice(shortlist.length),
        ]
      })

      const topK = Math.max(0, Math.floor(options?.topK ?? ranked.length))
      const finalResults = yield* addDeclarations(
        options?.groupByFile ? groupByFile(ranked, topK) : ranked.slice(0, topK),
      )

      const hydratedResults = options?.noContent
        ? finalResults
        : yield* Effect.forEach(finalResults, (result) =>
            loadSource(result, options?.contextLines ?? 0).pipe(
              Effect.map((source) => ({ ...result, ...source })),
            ),
          )

      return {
        dense,
        results: hydratedResults.map((result, index) => ({ ...result, rank: index + 1 })),
        validationErrors: buildChunkValidationErrors(malformedLines),
      }
    })

  return { prepareModels, queryProject } as const
})

export const QueryProjectLive = Layer.effect(QueryProject, make)
