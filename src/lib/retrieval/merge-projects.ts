import {
  QUERY_DEFAULTS,
  type ProjectQueryResponse,
  type QueryRequest,
  type QueryResponse,
} from "../../domain/query.js"
import {
  BASE_WEIGHTS,
  PRODUCTION_ROUTER_CONFIG,
  type ChannelName,
  type FileSignalName,
  type RankingWeights,
} from "../../domain/retrieval.js"
import { fuseWithFiles } from "./fuse-with-files.js"

type MergedResult = QueryResponse["results"][number]
type Location = { readonly root: string; readonly file: string }

/** Drop items whose key already came from another project. A project may use a key repeatedly. */
const dropFoundByOthers = <A extends Location>(
  items: readonly A[],
  keyOf: (item: A) => string,
): readonly A[] => {
  const roots = new Map<string, string>()
  return items.filter((item) => {
    const key = keyOf(item)
    const root = roots.get(key) ?? item.root
    roots.set(key, root)
    return root === item.root
  })
}

/** Mean of the weights that the projects chose for the query. */
const meanWeights = (responses: readonly ProjectQueryResponse[]): RankingWeights => {
  const chosen = responses.flatMap(({ weights }) => weights ?? [])
  if (chosen.length === 0) return BASE_WEIGHTS
  const mean = (name: keyof RankingWeights) =>
    chosen.reduce((sum, weights) => sum + weights[name], 0) / chosen.length
  return {
    identity: mean("identity"),
    camelcase: mean("camelcase"),
    bm25: mean("bm25"),
    dense: mean("dense"),
    sparse: mean("sparse"),
    coverage: mean("coverage"),
    importNames: mean("importNames"),
    fileStart: mean("fileStart"),
  }
}

/**
 * Rank the results of several projects together. The fused scores of a project only compare its own
 * chunks, so an unrelated project also has a best result with a high score. The raw channel scores
 * are fused again over the results of all projects instead, and the path weights applied to the new
 * scores. They only decide the order. Every result keeps the score from its project.
 */
export const mergeProjects = (
  { groupByFile = QUERY_DEFAULTS.groupByFile }: QueryRequest,
  responses: readonly ProjectQueryResponse[],
): readonly MergedResult[] => {
  // A project can contain another one, which finds the same files again.
  const path = ({ root, file }: Location) => `${root.replaceAll("\\", "/")}/${file}`
  // Two chunks of a long line have the same line range, so only another project repeats a chunk.
  const candidates = dropFoundByOthers(
    responses.flatMap(({ root, results }) => results.map((result) => ({ ...result, root }))),
    (result) => `${path(result)}:${result.startLine}-${result.endLine}`,
  )
  if (candidates.length === 0) return []

  const ranking = (channel: ChannelName | "coverage") =>
    candidates
      .flatMap(({ channels }, chunkIndex) => {
        const score = channels[channel]
        return score === undefined ? [] : [{ chunkIndex, score }]
      })
      .sort((left, right) => right.score - left.score)
  const rankings = {
    identity: ranking("identity"),
    camelcase: ranking("camelcase"),
    bm25: ranking("bm25"),
    dense: ranking("dense"),
    sparse: ranking("sparse"),
  }
  // A file without a value was not found by the signal, as in the search of its project.
  const fileRanking = (signal: FileSignalName) => {
    const scores = new Map(
      candidates.flatMap((candidate) => {
        const score = candidate.channels[signal]
        return score === undefined ? [] : [[path(candidate), score] as const]
      }),
    )
    return Array.from(scores, ([file, score]) => ({ file, score })).sort(
      (left, right) => right.score - left.score,
    )
  }
  const merged = fuseWithFiles(rankings, meanWeights(responses), PRODUCTION_ROUTER_CONFIG, {
    coverage: ranking("coverage"),
    rankings: { importNames: fileRanking("importNames"), fileStart: fileRanking("fileStart") },
    fileOf: (chunkIndex) => path(candidates[chunkIndex]!),
  })
    .map(({ chunkIndex, score }) => {
      const candidate = candidates[chunkIndex]!
      return { candidate, fused: score * candidate.pathWeight }
    })
    .sort((left, right) => right.fused - left.fused)
    .map(({ candidate }) => candidate)

  const isReranked = responses.every(
    ({ results }) => results.length === 0 || results[0]!.rerankScore !== undefined,
  )
  if (isReranked) {
    const rerankScore = (result: MergedResult) => result.rerankScore ?? Number.NEGATIVE_INFINITY
    merged.sort((left, right) => {
      const difference = rerankScore(right) - rerankScore(left)
      return Number.isNaN(difference) ? 0 : difference
    })
  }
  // Both projects may consider another chunk of the file the best one.
  return (groupByFile ? dropFoundByOthers(merged, path) : merged).map(
    ({ channels: _channels, pathWeight: _pathWeight, ...result }, index) => ({
      ...result,
      rank: index + 1,
    }),
  )
}
