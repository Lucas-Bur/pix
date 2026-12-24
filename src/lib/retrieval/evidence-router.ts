import type { IdentifierIndexMaps } from "../../domain/identifier-index.js"
import type { Bm25Index } from "../../domain/ports.js"
import {
  BASE_WEIGHTS,
  OWN_SIGNAL_NAMES,
  QUERY_SIGNAL_NAMES,
  SIGNAL_COEFFICIENTS,
  type ChannelName,
  type ChannelRankings,
  type ChannelWeights,
  type EvidenceRouterParameters,
  type FileSignalName,
  type OwnSignalName,
  type QuerySignalName,
  type RankingWeights,
} from "../../domain/retrieval.js"
import { splitIdentifier } from "../parsing/split-identifier.js"
import { rankIdentity } from "./identity.js"
import { lookup } from "./lookup.js"
import { tokenize } from "./tokenize.js"

const SCORE_REFERENCE_RANK = 9
const SCORE_GEOMETRY_DEPTH = 20
const PAIRWISE_AGREEMENT_DEPTHS = [5, 10, 20] as const
const DENSE_TAIL_RANK = 19

/** Query-term coverage measured independently for lexical and identifier channels. */
export interface QueryTermCoverage {
  readonly bm25Idf: number
  readonly identity: number
  readonly camelcase: number
}

/** Scale-independent score-curve evidence for one channel. */
interface ScoreGeometryEvidence {
  readonly top1Top2Gap: number
  readonly top1Top3Gap: number
  readonly top1Top10Gap: number
  readonly top3Top20Gap: number
  readonly areaUnderCurve: number
  readonly plateauWidth: number
  readonly entropy: number
  readonly effectiveCandidateCount: number
  readonly confidence: number
}

/** Symmetric agreement between each pair of physical retrieval channels. */
interface PairwiseAgreementEvidence {
  readonly identityCamelcase: number
  readonly identityBm25: number
  readonly identityDense: number
  readonly identitySparse: number
  readonly camelcaseBm25: number
  readonly camelcaseDense: number
  readonly camelcaseSparse: number
  readonly bm25Dense: number
  readonly bm25Sparse: number
  readonly denseSparse: number
}

/** Confidence derived from the dense channel score distribution. */
interface DenseConfidenceEvidence {
  readonly topScoreRelativeToMedian: number
  readonly robustDeviation: number
  readonly scoreTail: number
  readonly confidence: number
}

/** Evidence available for one channel during routing. */
interface ChannelEvidence {
  readonly available: boolean
  readonly scoreSeparation: number
  readonly pairwiseAgreement: number
  readonly scoreGeometry: ScoreGeometryEvidence
  readonly termCoverage: number
  readonly denseConfidence: number
}

/** Complete observable evidence used by the evidence router. */
export interface RoutingEvidence {
  readonly tokenCount: number
  readonly identifierLikelihood: number
  readonly queryLengthSignal: number
  readonly termCoverage: QueryTermCoverage
  readonly pairwiseAgreement: PairwiseAgreementEvidence
  readonly denseConfidence: DenseConfidenceEvidence
  readonly channels: Readonly<Record<ChannelName, ChannelEvidence>>
}

const ZERO_TERM_COVERAGE: QueryTermCoverage = { bm25Idf: 0, identity: 0, camelcase: 0 }

const clamp = (value: number): number => Math.max(0, Math.min(1, value))

const idf = (documentCount: number, documentFrequency: number): number =>
  Math.log(1 + (documentCount - documentFrequency + 0.5) / (documentFrequency + 0.5))

/** Build query-term coverage signals from the indexes used by lexical channels. */
export const buildQueryTermCoverage = (
  query: string,
  bm25Index: Bm25Index,
  identifierIndex: IdentifierIndexMaps,
): QueryTermCoverage => {
  const terms = [...new Set(tokenize(query))]
  if (terms.length === 0) return ZERO_TERM_COVERAGE

  const documentCount = bm25Index.chunkLengths.length
  const idfs = terms.map((term) => {
    const frequency = lookup(bm25Index.docFreqs, term)
    return { idf: idf(documentCount, frequency ?? 0), covered: frequency !== undefined }
  })
  const totalIdf = idfs.reduce((sum, term) => sum + term.idf, 0)
  const coveredIdf = idfs.reduce((sum, term) => sum + (term.covered ? term.idf : 0), 0)
  const camelcaseTerms = [...new Set(splitIdentifier(query))]
  const coveredCamelcaseTerms = camelcaseTerms.filter(
    (term) => (lookup(identifierIndex.split, term)?.length ?? 0) > 0,
  ).length

  return {
    bm25Idf: totalIdf === 0 ? 0 : coveredIdf / totalIdf,
    identity: rankIdentity(query, identifierIndex).length > 0 ? 1 : 0,
    camelcase: camelcaseTerms.length === 0 ? 0 : coveredCamelcaseTerms / camelcaseTerms.length,
  }
}

const normalizedGap = (top: number, reference: number): number =>
  clamp((top - reference) / (Math.abs(top) + Math.abs(reference) + Number.EPSILON))

const scoreSeparation = (ranking: ChannelRankings[ChannelName]): number => {
  if (ranking.length === 0) return 0
  if (ranking.length === 1) return 1
  const top = ranking[0].score
  const reference = ranking[Math.min(SCORE_REFERENCE_RANK, ranking.length - 1)].score
  return normalizedGap(top, reference)
}

const scoreGeometry = (ranking: ChannelRankings[ChannelName]): ScoreGeometryEvidence => {
  if (ranking.length === 0)
    return {
      top1Top2Gap: 0,
      top1Top3Gap: 0,
      top1Top10Gap: 0,
      top3Top20Gap: 0,
      areaUnderCurve: 0,
      plateauWidth: 0,
      entropy: 0,
      effectiveCandidateCount: 0,
      confidence: 0,
    }
  if (ranking.length === 1)
    return {
      top1Top2Gap: 1,
      top1Top3Gap: 1,
      top1Top10Gap: 1,
      top3Top20Gap: 1,
      areaUnderCurve: 1,
      plateauWidth: 0,
      entropy: 0,
      effectiveCandidateCount: 0,
      confidence: 1,
    }

  const scores = ranking.slice(0, SCORE_GEOMETRY_DEPTH).map((entry) => entry.score)
  const top = scores[0]
  const last = scores[scores.length - 1]
  const range = top - last
  const normalized =
    range === 0 ? scores.map(() => 1) : scores.map((score) => clamp((score - last) / range))
  const areaUnderCurve = normalized.reduce((sum, score) => sum + score, 0) / normalized.length
  const plateauWidth = normalized.filter((score) => score >= 0.9).length / normalized.length
  const total = normalized.reduce((sum, score) => sum + score, 0)
  const probabilities =
    total === 0
      ? normalized.map(() => 1 / normalized.length)
      : normalized.map((score) => score / total)
  const entropyDenominator = Math.log(probabilities.length)
  const entropy =
    entropyDenominator === 0
      ? 0
      : -probabilities
          .filter((probability) => probability > 0)
          .reduce((sum, probability) => sum + probability * Math.log(probability), 0) /
        entropyDenominator
  const effectiveCount = 1 / probabilities.reduce((sum, probability) => sum + probability ** 2, 0)
  const effectiveCandidateCount = (effectiveCount - 1) / Math.max(1, probabilities.length - 1)
  const top1Top2Gap = normalizedGap(scores[0], scores[Math.min(1, scores.length - 1)])
  const top1Top3Gap = normalizedGap(scores[0], scores[Math.min(2, scores.length - 1)])
  const top1Top10Gap = normalizedGap(scores[0], scores[Math.min(9, scores.length - 1)])
  const top3Top20Gap = normalizedGap(
    scores[Math.min(2, scores.length - 1)],
    scores[Math.min(19, scores.length - 1)],
  )
  const gapConfidence = (top1Top2Gap + top1Top3Gap + top1Top10Gap + top3Top20Gap) / 4
  const concentrationConfidence =
    (1 - areaUnderCurve + 1 - plateauWidth + 1 - entropy + 1 - effectiveCandidateCount) / 4

  return {
    top1Top2Gap,
    top1Top3Gap,
    top1Top10Gap,
    top3Top20Gap,
    areaUnderCurve,
    plateauWidth,
    entropy,
    effectiveCandidateCount,
    confidence: clamp((gapConfidence + concentrationConfidence) / 2),
  }
}

const directionalAgreement = (
  source: ChannelRankings[ChannelName],
  target: ChannelRankings[ChannelName],
  depth: number,
): number => {
  const sourceTop = source.slice(0, depth)
  const targetTop = target.slice(0, depth)
  if (sourceTop.length === 0 || targetTop.length === 0) return 0
  let possible = 0
  let agreement = 0
  for (let sourceRank = 0; sourceRank < sourceTop.length; sourceRank++) {
    const sourceWeight = 1 / (sourceRank + 1)
    possible += sourceWeight
    const targetRank = targetTop.findIndex(
      (entry) => entry.chunkIndex === sourceTop[sourceRank].chunkIndex,
    )
    if (targetRank >= 0) agreement += sourceWeight / (targetRank + 1)
  }
  return possible === 0 ? 0 : agreement / possible
}

const pairAgreement = (
  left: ChannelRankings[ChannelName],
  right: ChannelRankings[ChannelName],
): number =>
  PAIRWISE_AGREEMENT_DEPTHS.reduce(
    (sum, depth) =>
      sum +
      (directionalAgreement(left, right, depth) + directionalAgreement(right, left, depth)) / 2,
    0,
  ) / PAIRWISE_AGREEMENT_DEPTHS.length

const buildPairwiseAgreement = (rankings: ChannelRankings): PairwiseAgreementEvidence => ({
  identityCamelcase: pairAgreement(rankings.identity, rankings.camelcase),
  identityBm25: pairAgreement(rankings.identity, rankings.bm25),
  identityDense: pairAgreement(rankings.identity, rankings.dense),
  identitySparse: pairAgreement(rankings.identity, rankings.sparse),
  camelcaseBm25: pairAgreement(rankings.camelcase, rankings.bm25),
  camelcaseDense: pairAgreement(rankings.camelcase, rankings.dense),
  camelcaseSparse: pairAgreement(rankings.camelcase, rankings.sparse),
  bm25Dense: pairAgreement(rankings.bm25, rankings.dense),
  bm25Sparse: pairAgreement(rankings.bm25, rankings.sparse),
  denseSparse: pairAgreement(rankings.dense, rankings.sparse),
})

const channelPairwiseAgreement = (
  channel: ChannelName,
  pairwise: PairwiseAgreementEvidence,
): number => {
  switch (channel) {
    case "identity":
      return (
        (pairwise.identityCamelcase +
          pairwise.identityBm25 +
          pairwise.identityDense +
          pairwise.identitySparse) /
        4
      )
    case "camelcase":
      return (
        (pairwise.identityCamelcase +
          pairwise.camelcaseBm25 +
          pairwise.camelcaseDense +
          pairwise.camelcaseSparse) /
        4
      )
    case "bm25":
      return (
        (pairwise.identityBm25 +
          pairwise.camelcaseBm25 +
          pairwise.bm25Dense +
          pairwise.bm25Sparse) /
        4
      )
    case "dense":
      return (
        (pairwise.identityDense +
          pairwise.camelcaseDense +
          pairwise.bm25Dense +
          pairwise.denseSparse) /
        4
      )
    case "sparse":
      return (
        (pairwise.identitySparse +
          pairwise.camelcaseSparse +
          pairwise.bm25Sparse +
          pairwise.denseSparse) /
        4
      )
  }
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
}

const buildDenseConfidence = (ranking: ChannelRankings["dense"]): DenseConfidenceEvidence => {
  if (ranking.length === 0)
    return { topScoreRelativeToMedian: 0, robustDeviation: 0, scoreTail: 0, confidence: 0 }
  if (ranking.length === 1)
    return { topScoreRelativeToMedian: 1, robustDeviation: 1, scoreTail: 1, confidence: 1 }

  const scores = ranking.map((entry) => entry.score)
  const top = scores[0]
  const scoreMedian = median(scores)
  const deviations = scores.map((score) => Math.abs(score - scoreMedian))
  const mad = median(deviations)
  const topMedianGap = top - scoreMedian
  const topScoreRelativeToMedian = clamp(
    topMedianGap / (Math.abs(top) + Math.abs(scoreMedian) + Number.EPSILON),
  )
  const robustDeviation = clamp(topMedianGap / (1.4826 * mad + Number.EPSILON) / 6)
  const tail = scores[Math.min(DENSE_TAIL_RANK, scores.length - 1)]
  const scoreTail = topMedianGap === 0 ? 0 : clamp((tail - scoreMedian) / topMedianGap)

  return {
    topScoreRelativeToMedian,
    robustDeviation,
    scoreTail,
    confidence: (topScoreRelativeToMedian + robustDeviation + scoreTail) / 3,
  }
}

/** Derive observable evidence from one query and its channel rankings. */
export const buildRoutingEvidence = (
  query: string,
  rankings: ChannelRankings,
  termCoverage: QueryTermCoverage = ZERO_TERM_COVERAGE,
): RoutingEvidence => {
  const tokenCount = tokenize(query).length
  const identifierLikelihood = query !== "" && !/\s/u.test(query) ? 1 : 0
  const pairwiseAgreement = buildPairwiseAgreement(rankings)
  const denseConfidence = buildDenseConfidence(rankings.dense)
  const channelTermCoverage = (channel: ChannelName): number => {
    switch (channel) {
      case "identity":
        return termCoverage.identity
      case "camelcase":
        return termCoverage.camelcase
      case "bm25":
        return termCoverage.bm25Idf
      case "dense":
      case "sparse":
        return 0.5
    }
  }
  const channelEvidence = (channel: ChannelName): ChannelEvidence => ({
    available: rankings[channel].length > 0,
    scoreSeparation: scoreSeparation(rankings[channel]),
    pairwiseAgreement: channelPairwiseAgreement(channel, pairwiseAgreement),
    scoreGeometry: scoreGeometry(rankings[channel]),
    termCoverage: channelTermCoverage(channel),
    denseConfidence: channel === "dense" ? denseConfidence.confidence : 0.5,
  })

  return {
    tokenCount,
    identifierLikelihood,
    queryLengthSignal: tokenCount <= 2 ? 0 : tokenCount >= 8 ? 1 : 0.5,
    termCoverage,
    pairwiseAgreement,
    denseConfidence,
    channels: {
      identity: channelEvidence("identity"),
      camelcase: channelEvidence("camelcase"),
      bm25: channelEvidence("bm25"),
      dense: channelEvidence("dense"),
      sparse: channelEvidence("sparse"),
    },
  }
}

/** Calculate non-negative per-channel fusion weights from observable evidence. */
export const routeWithEvidence = (
  evidence: RoutingEvidence,
  config: EvidenceRouterParameters,
): ChannelWeights => {
  const weight = (channel: ChannelName): number => {
    const channelEvidence = evidence.channels[channel]
    if (!channelEvidence.available) return 0
    const scoreFactor =
      1 - config.scoreInfluence[channel] * (1 - channelEvidence.scoreSeparation) * 0.75
    const pairwiseAgreementFactor =
      1 - config.pairwiseAgreementInfluence[channel] * (1 - channelEvidence.pairwiseAgreement) * 0.5
    const geometryFactor =
      1 +
      config.geometryInfluence[channel] * (2 * channelEvidence.scoreGeometry.confidence - 1) * 0.5
    const termCoverageFactor =
      1 + config.termCoverageInfluence[channel] * (2 * channelEvidence.termCoverage - 1) * 0.5
    const denseConfidenceFactor =
      1 + config.denseConfidenceInfluence[channel] * (2 * channelEvidence.denseConfidence - 1) * 0.5
    const identifierFactor =
      1 + config.identifierInfluence[channel] * (2 * evidence.identifierLikelihood - 1) * 0.5
    const lengthFactor =
      1 + config.queryLengthInfluence[channel] * (2 * evidence.queryLengthSignal - 1) * 0.5
    return Math.max(
      0,
      config.baseWeights[channel] *
        scoreFactor *
        geometryFactor *
        termCoverageFactor *
        denseConfidenceFactor *
        pairwiseAgreementFactor *
        identifierFactor *
        lengthFactor,
    )
  }

  return {
    identity: weight("identity"),
    camelcase: weight("camelcase"),
    bm25: weight("bm25"),
    dense: weight("dense"),
    sparse: weight("sparse"),
  }
}

/** Signals of the whole query, in the names that the coefficients use. */
export const querySignals = (evidence: RoutingEvidence): Record<QuerySignalName, number> => ({
  identifierLikelihood: evidence.identifierLikelihood,
  queryLength: evidence.queryLengthSignal,
  denseConfidence: evidence.denseConfidence.confidence,
  bm25Coverage: evidence.termCoverage.bm25Idf,
  camelcaseCoverage: evidence.termCoverage.camelcase,
  identityCoverage: evidence.termCoverage.identity,
  bm25DenseAgreement: evidence.pairwiseAgreement.bm25Dense,
  denseSparseAgreement: evidence.pairwiseAgreement.denseSparse,
})

/** Signals of the ranking of one channel, in the names that the coefficients use. */
export const ownSignals = (
  { channels }: RoutingEvidence,
  channel: ChannelName,
): Record<OwnSignalName, number> => ({
  ownSeparation: channels[channel].scoreSeparation,
  ownAgreement: channels[channel].pairwiseAgreement,
  ownGeometry: channels[channel].scoreGeometry.confidence,
})

/** Weights of a product query: the base weights, adjusted by the fitted coefficients. */
export const productionWeights = (evidence: RoutingEvidence): RankingWeights => {
  const query = querySignals(evidence)
  const queryExponent = (name: ChannelName | FileSignalName): number => {
    const coefficients = SIGNAL_COEFFICIENTS[name]
    return QUERY_SIGNAL_NAMES.reduce(
      (sum, signal) => sum + coefficients[signal] * query[signal],
      coefficients.constant,
    )
  }
  const channelWeight = (name: ChannelName): number => {
    const own = ownSignals(evidence, name)
    const coefficients = SIGNAL_COEFFICIENTS[name]
    const exponent = OWN_SIGNAL_NAMES.reduce(
      (sum, signal) => sum + coefficients[signal] * own[signal],
      queryExponent(name),
    )
    return BASE_WEIGHTS[name] * Math.exp(exponent)
  }
  const fileWeight = (name: FileSignalName): number =>
    BASE_WEIGHTS[name] * Math.exp(queryExponent(name))

  return {
    identity: channelWeight("identity"),
    camelcase: channelWeight("camelcase"),
    bm25: channelWeight("bm25"),
    dense: channelWeight("dense"),
    sparse: channelWeight("sparse"),
    importNames: fileWeight("importNames"),
    fileStart: fileWeight("fileStart"),
  }
}
