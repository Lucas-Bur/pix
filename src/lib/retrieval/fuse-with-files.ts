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

/** Rankings that score the chunks which the channels found, and add none. */
export interface OtherRankings {
  /** How much of the query each chunk contains, see `rankCoverage`. */
  readonly coverage: readonly RankedChunk[]
  /** Rankings of whole files. */
  readonly rankings: FileRankings
  /** File of a ranked chunk. */
  readonly fileOf: (chunkIndex: number) => string | undefined
}

/**
 * Fuse the channels by their weights, then add the coverage of each chunk and the value of its
 * file. The scores are roughly 0 to 1. Only the channels find chunks, the other rankings move
 * them.
 */
export const fuseWithFiles = (
  rankings: ChannelRankings,
  weights: RankingWeights,
  { fusion, candidateDepth }: Pick<EvidenceRouterConfig, "fusion" | "candidateDepth">,
  { coverage, rankings: fileRankings, fileOf }: OtherRankings,
): readonly RankedChunk[] => {
  let sumWeights = CHANNEL_NAMES.reduce(
    (sum, channel) => sum + (rankings[channel].length > 0 ? weights[channel] : 0),
    0,
  )
  const fileValues = new Map<string, number>()
  for (const signal of FILE_SIGNAL_NAMES) {
    const ranked = fileRankings[signal]
    const weight = weights[signal]
    if (ranked.length > 0) sumWeights += weight
    for (const [index, value] of distributionScores(ranked).entries()) {
      const { file } = ranked[index]!
      fileValues.set(file, (fileValues.get(file) ?? 0) + weight * value)
    }
  }
  const covered = coverage.slice(0, candidateDepth)
  if (covered.length > 0) sumWeights += weights.coverage
  const coverageValues = new Map(
    distributionScores(covered).map((value, index) => [covered[index]!.chunkIndex, value]),
  )
  const channelScale = fusion === "rrf" ? K : 1
  return fuseRankings(fusion, rankings, weights, candidateDepth)
    .map(({ chunkIndex, score }) => {
      const file = fileOf(chunkIndex)
      const fileValue = file === undefined ? 0 : (fileValues.get(file) ?? 0)
      const coverageValue = weights.coverage * (coverageValues.get(chunkIndex) ?? 0)
      return { chunkIndex, score: (score * channelScale + coverageValue + fileValue) / sumWeights }
    })
    .sort((left, right) => right.score - left.score || left.chunkIndex - right.chunkIndex)
}
