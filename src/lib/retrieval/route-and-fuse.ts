import type { RankedChunk } from "../../domain/ports.js"
import {
  CHANNEL_NAMES,
  FILE_SIGNAL_NAMES,
  FILE_SIGNAL_WEIGHTS,
  type ChannelRankings,
  type EvidenceRouterConfig,
  type FileRankings,
} from "../../domain/retrieval.js"
import { routeWithEvidence, type RoutingEvidence, type WeightFactors } from "./evidence-router.js"
import { distributionScores, fuseRankings } from "./fusion.js"
import { K } from "./rrf.js"

/** Rankings of whole files, and the file of each ranked chunk. */
export interface FileSignals {
  readonly rankings: FileRankings
  readonly fileOf: (chunkIndex: number) => string | undefined
}

/**
 * Weight the channels by the evidence, fuse them, and add the value of each file to its chunks. The
 * scores are roughly 0 to 1. A file signal finds no chunks, it only moves those of the channels.
 * Without `factors`, the weights of the configuration apply unchanged.
 */
export const routeAndFuse = (
  rankings: ChannelRankings,
  evidence: RoutingEvidence,
  config: EvidenceRouterConfig,
  files: FileSignals,
  factors?: WeightFactors,
): readonly RankedChunk[] => {
  const routed = routeWithEvidence(evidence, config)
  const weights = factors
    ? {
        identity: routed.identity * factors.identity,
        camelcase: routed.camelcase * factors.camelcase,
        bm25: routed.bm25 * factors.bm25,
        dense: routed.dense * factors.dense,
        sparse: routed.sparse * factors.sparse,
      }
    : routed
  let sumWeights = CHANNEL_NAMES.reduce(
    (sum, channel) => sum + (rankings[channel].length > 0 ? weights[channel] : 0),
    0,
  )
  const fileValues = new Map<string, number>()
  for (const signal of FILE_SIGNAL_NAMES) {
    const ranked = files.rankings[signal]
    const weight = FILE_SIGNAL_WEIGHTS[signal] * (factors?.[signal] ?? 1)
    if (ranked.length > 0) sumWeights += weight
    for (const [index, value] of distributionScores(ranked).entries()) {
      const { file } = ranked[index]!
      fileValues.set(file, (fileValues.get(file) ?? 0) + weight * value)
    }
  }
  const channelScale = config.fusion === "rrf" ? K : 1
  return fuseRankings(config.fusion, rankings, weights, config.candidateDepth)
    .map(({ chunkIndex, score }) => {
      const file = files.fileOf(chunkIndex)
      const fileValue = file === undefined ? 0 : (fileValues.get(file) ?? 0)
      return { chunkIndex, score: (score * channelScale + fileValue) / sumWeights }
    })
    .sort((left, right) => right.score - left.score || left.chunkIndex - right.chunkIndex)
}
