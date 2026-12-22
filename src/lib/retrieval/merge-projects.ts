import {
  QUERY_DEFAULTS,
  type ProjectQueryResponse,
  type QueryRequest,
  type QueryResponse,
} from "../../domain/query.js"
import { resolveRouterConfig, type ChannelName } from "../../domain/retrieval.js"
import { buildRoutingEvidence } from "./evidence-router.js"
import { routeAndFuse } from "./route-and-fuse.js"

type MergedResult = QueryResponse["results"][number]
type Location = { readonly root: string; readonly file: string }

/** Keep the first item of each key. */
const dedupe = <A>(items: readonly A[], keyOf: (item: A) => string): readonly A[] => {
  const seen = new Set<string>()
  return items.filter((item) => {
    const key = keyOf(item)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * Rank the results of several projects together. The fused scores of a project only compare its own
 * chunks, so an unrelated project also has a best result with a high score. The raw channel scores
 * are fused again over the results of all projects instead.
 */
export const mergeProjects = (
  { query, groupByFile = QUERY_DEFAULTS.groupByFile }: QueryRequest,
  responses: readonly ProjectQueryResponse[],
): readonly MergedResult[] => {
  // A project can contain another one, which finds the same files again.
  const path = ({ root, file }: Location) => `${root.replaceAll("\\", "/")}/${file}`
  const candidates = dedupe(
    responses.flatMap(({ root, results }) => results.map((result) => ({ ...result, root }))),
    (result) => `${path(result)}:${result.startLine}-${result.endLine}`,
  )
  if (candidates.length === 0) return []

  const ranking = (channel: ChannelName) =>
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
  const merged = routeAndFuse(
    rankings,
    buildRoutingEvidence(query, rankings),
    resolveRouterConfig(responses[0]!.dense.model),
  ).map(({ chunkIndex, score }) => ({ ...candidates[chunkIndex]!, score }))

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
  return (groupByFile ? dedupe(merged, path) : merged).map(
    ({ channels: _channels, ...result }, index) => ({ ...result, rank: index + 1 }),
  )
}
