import { Context, Effect, Layer } from "effect"
import ignore from "ignore"

import { denseModelIdentity } from "../domain/config.js"
import type { DtypeMismatchError, VectorDecodeError } from "../domain/dtype.js"
import {
  ModelMismatchError,
  NoIndexError,
  type AllConfigErrors,
  type AllEmbedderErrors,
  type AllStoreErrors,
} from "../domain/errors.js"
import { ConfigStore, Embedder, IndexStore, Reranker, SparseEmbedder } from "../domain/ports.js"
import type {
  ChunkMetadata,
  LineRange,
  SearchOptions,
  SearchResponse,
  SearchResult,
} from "../domain/ports.js"
import {
  type EvidenceRouterConfig,
  resolveRouterConfig,
  type ChannelRankings,
} from "../domain/retrieval.js"
import { buildChunkValidationErrors } from "../lib/config/validation.js"
import { checkDenseSettings } from "../lib/embedder/resolve.js"
import { rankBm25 } from "../lib/retrieval/bm25.js"
import { rankCamelCase } from "../lib/retrieval/camelcase.js"
import {
  buildQueryTermCoverage,
  buildRoutingEvidence,
  routeWithEvidence,
  type RoutingEvidence,
} from "../lib/retrieval/evidence-router.js"
import { fuseRankings } from "../lib/retrieval/fusion.js"
import { rankIdentity } from "../lib/retrieval/identity.js"
import { K } from "../lib/retrieval/rrf.js"

type PathFilter = { ignores(path: string): boolean }

interface RankedResult extends Omit<SearchResult, "rank"> {
  readonly startOffset: number
  readonly endOffset: number
  readonly contentHash: string
}

const makePathFilter = (patterns: readonly string[] = []): PathFilter | null =>
  patterns.length > 0 ? ignore().add([...patterns]) : null

/**
 * Apply `--ignore` and `--only` path filters to ranked search results. Both filters are deny/allow
 * lists with gitignore-style patterns; `ignorePaths` removes matches, `onlyPaths` keeps only
 * matches. When both are active, a result must survive `ignorePaths` AND pass `onlyPaths`. When
 * neither is set, the input is returned unchanged (as a fresh array — never the same reference).
 */
export const filterResults = <T extends Pick<SearchResult, "file">>(
  results: readonly T[],
  options: SearchOptions | undefined,
): T[] => {
  const ignoreFilter = makePathFilter(options?.ignorePaths)
  const onlyFilter = makePathFilter(options?.onlyPaths)
  if (!ignoreFilter && !onlyFilter) return [...results]
  return results.filter((r) => {
    if (ignoreFilter && ignoreFilter.ignores(r.file)) return false
    if (onlyFilter && !onlyFilter.ignores(r.file)) return false
    return true
  })
}

/** Further matches listed per file. In a small project every chunk ranks, relevant or not. */
const MAX_OTHER_RANGES = 3

/**
 * Keep the best chunk of each file and attach the line ranges of its next matches. Stops at the
 * first file beyond `topK`, so only chunks ranked above it are listed.
 */
const groupByFile = <T extends Pick<SearchResult, "file"> & LineRange>(
  ranked: readonly T[],
  topK: number,
): (T & Pick<SearchResult, "otherRanges">)[] => {
  const files = new Map<string, { readonly best: T; readonly otherRanges: LineRange[] }>()
  for (const result of ranked) {
    const { startLine, endLine } = result
    const known = files.get(result.file)
    if (!known) {
      if (files.size >= topK) break
      files.set(result.file, { best: result, otherRanges: [] })
    } else if (known.otherRanges.length < MAX_OTHER_RANGES) {
      known.otherRanges.push({ startLine, endLine })
    }
  }
  return [...files.values()].map(({ best, otherRanges }) =>
    otherRanges.length > 0 ? { ...best, otherRanges } : best,
  )
}

const fuseResults = (
  rankings: ChannelRankings,
  evidence: RoutingEvidence,
  config: EvidenceRouterConfig,
  entryMap: Map<number, ChunkMetadata>,
): RankedResult[] => {
  const weights = routeWithEvidence(evidence, config)
  const sumWeights =
    (rankings.identity.length > 0 ? weights.identity : 0) +
    (rankings.camelcase.length > 0 ? weights.camelcase : 0) +
    (rankings.bm25.length > 0 ? weights.bm25 : 0) +
    (rankings.dense.length > 0 ? weights.dense : 0) +
    (rankings.sparse.length > 0 ? weights.sparse : 0)
  const fused = fuseRankings(config.fusion, rankings, weights, config.candidateDepth)
  const scoreScale = config.fusion === "rrf" ? K : 1
  const results: RankedResult[] = []
  for (const { chunkIndex, score } of fused) {
    const entry = entryMap.get(chunkIndex)
    if (!entry) continue
    results.push({
      score: sumWeights === 0 ? 0 : (score * scoreScale) / sumWeights,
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
      | DtypeMismatchError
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

  const prepareModels = Effect.gen(function* () {
    const { reranker: settings } = yield* configStore.readConfig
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

  const queryProject = (
    queryText: string,
    options?: SearchOptions,
  ): Effect.Effect<
    SearchResponse,
    | AllConfigErrors
    | AllEmbedderErrors
    | AllStoreErrors
    | NoIndexError
    | DtypeMismatchError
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
      const { entries, bm25Index, identifierIndex, malformedLines } = yield* store.loadSearchData
      if (entries.length === 0) {
        return {
          results: [],
          validationErrors: buildChunkValidationErrors(malformedLines),
        }
      }
      const [embedding, sparseQuery] = yield* Effect.all(
        [embedder.embed(queryText), sparseEmbedder.tokenizeQuery(queryText)],
        { concurrency: 2 },
      )

      const lexicalRanks = rankBm25(queryText, bm25Index)
      const [denseRanks, sparseRanks] = yield* Effect.all(
        [store.searchDense(embedding), store.searchSparse(sparseQuery)],
        { concurrency: 2 },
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
      const routerConfig = resolveRouterConfig(config.embedder.model, options?.profile)
      const evidence = buildRoutingEvidence(
        queryText,
        rankings,
        buildQueryTermCoverage(queryText, bm25Index, identifierIndex),
      )
      const results = Object.values(rankings).some((list) => list.length > 0)
        ? fuseResults(rankings, evidence, routerConfig, entryMap)
        : []
      const filtered = filterResults(results, options)

      const settings = config.reranker
      const ranked = yield* Effect.gen(function* () {
        if (!settings || filtered.length < 2) return filtered
        const shortlist = filtered.slice(0, settings.candidates)
        if (shortlist.length < 2) return filtered
        const sources = yield* Effect.forEach(shortlist, (result) => loadSource(result, 0))
        const available = sources.flatMap(({ text }, index) =>
          text === null ? [] : [{ text, result: shortlist[index]! }],
        )
        if (available.length < 2) return filtered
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
          ...filtered.slice(shortlist.length),
        ]
      })

      const topK = Math.max(0, Math.floor(options?.topK ?? ranked.length))
      const finalResults = options?.groupByFile ? groupByFile(ranked, topK) : ranked.slice(0, topK)

      const hydratedResults = options?.noContent
        ? finalResults
        : yield* Effect.forEach(finalResults, (result) =>
            loadSource(result, options?.contextLines ?? 0).pipe(
              Effect.map((source) => ({ ...result, ...source })),
            ),
          )

      return {
        results: hydratedResults.map((result, index) => ({ ...result, rank: index + 1 })),
        validationErrors: buildChunkValidationErrors(malformedLines),
      }
    })

  return { prepareModels, queryProject } as const
})

export const QueryProjectLive = Layer.effect(QueryProject, make)
