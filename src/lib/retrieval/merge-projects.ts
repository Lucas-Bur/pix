import type { ProjectQueryResponse, QueryRequest, QueryResponse } from "../../domain/query.js"
import { resolveRouterConfig, type ChannelName } from "../../domain/retrieval.js"
import { buildRoutingEvidence } from "./evidence-router.js"
import { routeAndFuse } from "./route-and-fuse.js"

type MergedResult = QueryResponse["results"][number]

/**
 * Rank the results of several projects together. The fused scores of a project only compare its own
 * chunks, so an unrelated project also has a best result with a high score. The raw channel scores
 * are fused again over the results of all projects instead.
 */
export const mergeProjects = (
  { query, profile }: Pick<QueryRequest, "query" | "profile">,
  responses: readonly ProjectQueryResponse[],
): readonly MergedResult[] => {
  const seen = new Set<string>()
  const candidates = responses.flatMap(({ root, results }) =>
    results.flatMap((result) => {
      // A project can contain another one, which finds the same chunks again.
      const location = `${root}/${result.file}:${result.startLine}-${result.endLine}`
      if (seen.has(location)) return []
      seen.add(location)
      return [{ ...result, root }]
    }),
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
    resolveRouterConfig(responses[0]!.dense.model, profile),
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
  return merged.map(({ channels: _channels, ...result }, index) => ({ ...result, rank: index + 1 }))
}
