import type { RankedChunk } from "../../domain/ports.js"
import {
  CHANNEL_NAMES,
  type ChannelRankings,
  type EvidenceRouterConfig,
} from "../../domain/retrieval.js"
import { routeWithEvidence, type RoutingEvidence } from "./evidence-router.js"
import { fuseRankings } from "./fusion.js"
import { K } from "./rrf.js"

/** Weight the channels by the evidence and fuse them into scores of roughly 0 to 1. */
export const routeAndFuse = (
  rankings: ChannelRankings,
  evidence: RoutingEvidence,
  config: EvidenceRouterConfig,
): readonly RankedChunk[] => {
  const weights = routeWithEvidence(evidence, config)
  const sumWeights = CHANNEL_NAMES.reduce(
    (sum, channel) => sum + (rankings[channel].length > 0 ? weights[channel] : 0),
    0,
  )
  const scale = sumWeights === 0 ? 0 : (config.fusion === "rrf" ? K : 1) / sumWeights
  return fuseRankings(config.fusion, rankings, weights, config.candidateDepth).map(
    ({ chunkIndex, score }) => ({ chunkIndex, score: score * scale }),
  )
}
