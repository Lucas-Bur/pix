import type { RankedChunk } from "../../domain/ports.js"
import {
  CHANNEL_NAMES,
  FILE_SIGNAL_NAMES,
  type ChannelRankings,
  type EvidenceRouterConfig,
  type FileRankings,
  type RankingWeights,
} from "../../domain/retrieval.js"
import { distributionScores, fuseRankings } from "./fusion.js"
import { K } from "./rrf.js"

/** Rankings of whole files, and the file of each ranked chunk. */
export interface FileSignals {
  readonly rankings: FileRankings
  readonly fileOf: (chunkIndex: number) => string | undefined
}

/**
 * Fuse the channels by their weights and add the value of each file to its chunks. The scores are
 * roughly 0 to 1. A file signal finds no chunks, it only moves those of the channels.
 */
export const fuseWithFiles = (
  rankings: ChannelRankings,
  weights: RankingWeights,
  { fusion, candidateDepth }: Pick<EvidenceRouterConfig, "fusion" | "candidateDepth">,
  files: FileSignals,
): readonly RankedChunk[] => {
  let sumWeights = CHANNEL_NAMES.reduce(
    (sum, channel) => sum + (rankings[channel].length > 0 ? weights[channel] : 0),
    0,
  )
  const fileValues = new Map<string, number>()
  for (const signal of FILE_SIGNAL_NAMES) {
    const ranked = files.rankings[signal]
    const weight = weights[signal]
    if (ranked.length > 0) sumWeights += weight
    for (const [index, value] of distributionScores(ranked).entries()) {
      const { file } = ranked[index]!
      fileValues.set(file, (fileValues.get(file) ?? 0) + weight * value)
    }
  }
  const channelScale = fusion === "rrf" ? K : 1
  return fuseRankings(fusion, rankings, weights, candidateDepth)
    .map(({ chunkIndex, score }) => {
      const file = files.fileOf(chunkIndex)
      const fileValue = file === undefined ? 0 : (fileValues.get(file) ?? 0)
      return { chunkIndex, score: (score * channelScale + fileValue) / sumWeights }
    })
    .sort((left, right) => right.score - left.score || left.chunkIndex - right.chunkIndex)
}
