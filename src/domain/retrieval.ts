import { Schema } from "effect"

import type { RankedChunk, RankedFile } from "./ports.js"

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))
const NonNegativeNumber = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
const BoundedInfluence = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))
const SignedInfluence = Schema.Finite.check(Schema.isBetween({ minimum: -1, maximum: 1 }))

/** Physical retrieval channels that can contribute to a fused ranking. */
export const CHANNEL_NAMES = ["identity", "camelcase", "bm25", "dense", "sparse"] as const

/** Name of one physical retrieval channel. */
export type ChannelName = (typeof CHANNEL_NAMES)[number]

/** One ranked result list for every physical retrieval channel. */
export type ChannelRankings = Readonly<Record<ChannelName, readonly RankedChunk[]>>

const ChannelScore = Schema.optionalKey(Schema.Finite)

/** Raw score of each channel that found a chunk, and of each signal that found its file. */
export const ChannelScoresSchema = Schema.Struct({
  identity: ChannelScore,
  camelcase: ChannelScore,
  bm25: ChannelScore,
  dense: ChannelScore,
  sparse: ChannelScore,
  importNames: ChannelScore,
  fileStart: ChannelScore,
})

/** Supported score or rank fusion algorithms. */
export const FUSION_METHODS = ["rrf", "relative-score", "dbsf"] as const

/** Fusion algorithm name. */
const FusionMethodSchema = Schema.Literals(FUSION_METHODS)

/** Decoded fusion algorithm name. */
export type FusionMethod = typeof FusionMethodSchema.Type

/** Non-negative weight assigned to each physical retrieval channel. */
const ChannelWeightsSchema = Schema.Struct({
  identity: NonNegativeNumber,
  camelcase: NonNegativeNumber,
  bm25: NonNegativeNumber,
  dense: NonNegativeNumber,
  sparse: NonNegativeNumber,
})

/** Decoded per-channel fusion weights. */
export type ChannelWeights = typeof ChannelWeightsSchema.Type

/** Coefficients for evidence signals, bounded to the router's supported range. */
const ChannelCoefficientsSchema = Schema.Struct({
  identity: SignedInfluence,
  camelcase: SignedInfluence,
  bm25: SignedInfluence,
  dense: SignedInfluence,
  sparse: SignedInfluence,
})

/** Decoded per-channel evidence coefficients. */
export type ChannelCoefficients = typeof ChannelCoefficientsSchema.Type

const NonNegativeChannelCoefficientsSchema = Schema.Struct({
  identity: BoundedInfluence,
  camelcase: BoundedInfluence,
  bm25: BoundedInfluence,
  dense: BoundedInfluence,
  sparse: BoundedInfluence,
})

const EvidenceRouterParameterFields = {
  baseWeights: ChannelWeightsSchema,
  scoreInfluence: NonNegativeChannelCoefficientsSchema,
  geometryInfluence: NonNegativeChannelCoefficientsSchema,
  termCoverageInfluence: NonNegativeChannelCoefficientsSchema,
  pairwiseAgreementInfluence: NonNegativeChannelCoefficientsSchema,
  denseConfidenceInfluence: NonNegativeChannelCoefficientsSchema,
  identifierInfluence: ChannelCoefficientsSchema,
  queryLengthInfluence: ChannelCoefficientsSchema,
} as const

/** Evidence-router parameters that a validated benchmark candidate can promote to production. */
export const EvidenceRouterParametersSchema = Schema.Struct(EvidenceRouterParameterFields)

/** Explainable production fusion and evidence-router configuration. */
const EvidenceRouterConfigSchema = Schema.Struct({
  fusion: FusionMethodSchema,
  candidateDepth: PositiveInt,
  ...EvidenceRouterParameterFields,
})

/** Decoded production fusion and evidence-router configuration. */
export type EvidenceRouterConfig = typeof EvidenceRouterConfigSchema.Type

/** Router parameters independent of the selected fusion method and config metadata. */
export type EvidenceRouterParameters = typeof EvidenceRouterParametersSchema.Type

/** Decode and validate a fusion/router configuration at a boundary. */
export const decodeEvidenceRouterConfig = (input: unknown): EvidenceRouterConfig =>
  Schema.decodeUnknownSync(EvidenceRouterConfigSchema)(input)

/** Neutral coefficient vector used when an evidence family has no influence. */
export const ZERO_CHANNEL_COEFFICIENTS: ChannelCoefficients = {
  identity: 0,
  camelcase: 0,
  bm25: 0,
  dense: 0,
  sparse: 0,
}

/**
 * Base weights that every query starts from, see ADR-0032. `SIGNAL_COEFFICIENTS` adjusts them per
 * query. The influences below belong to the router search of the benchmark and are zero here.
 */
export const PRODUCTION_ROUTER_CONFIG: EvidenceRouterConfig = decodeEvidenceRouterConfig({
  fusion: "dbsf",
  candidateDepth: 200,
  baseWeights: { identity: 1.5, camelcase: 0.3, bm25: 0.25, dense: 1, sparse: 0.25 },
  scoreInfluence: ZERO_CHANNEL_COEFFICIENTS,
  geometryInfluence: ZERO_CHANNEL_COEFFICIENTS,
  termCoverageInfluence: ZERO_CHANNEL_COEFFICIENTS,
  pairwiseAgreementInfluence: ZERO_CHANNEL_COEFFICIENTS,
  denseConfidenceInfluence: ZERO_CHANNEL_COEFFICIENTS,
  identifierInfluence: ZERO_CHANNEL_COEFFICIENTS,
  queryLengthInfluence: ZERO_CHANNEL_COEFFICIENTS,
})

/** Signals that rank whole files instead of chunks. */
export const FILE_SIGNAL_NAMES = ["importNames", "fileStart"] as const

/** Name of one signal that ranks whole files. */
export type FileSignalName = (typeof FILE_SIGNAL_NAMES)[number]

/** One ranked list of files for every file signal. */
export type FileRankings = Readonly<Record<FileSignalName, readonly RankedFile[]>>

/** Signals that describe the whole query, each from 0 to 1. */
export const QUERY_SIGNAL_NAMES = [
  "identifierLikelihood",
  "queryLength",
  "denseConfidence",
  "bm25Coverage",
  "camelcaseCoverage",
  "identityCoverage",
  "bm25DenseAgreement",
  "denseSparseAgreement",
] as const

/** Signals that describe the ranking of the channel whose weight is adjusted, each from 0 to 1. */
export const OWN_SIGNAL_NAMES = ["ownSeparation", "ownAgreement", "ownGeometry"] as const

/** Name of one signal that describes the whole query. */
export type QuerySignalName = (typeof QUERY_SIGNAL_NAMES)[number]

/** Name of one signal that describes the ranking of a channel. */
export type OwnSignalName = (typeof OWN_SIGNAL_NAMES)[number]

/** Constant and coefficients of each weight. File signals have no signals of their own. */
export type SignalCoefficients = Readonly<
  Record<ChannelName, Readonly<Record<"constant" | QuerySignalName | OwnSignalName, number>>> &
    Record<FileSignalName, Readonly<Record<"constant" | QuerySignalName, number>>>
>

/** One value for every channel and file signal. */
export const RankingWeightsSchema = Schema.Struct({
  identity: Schema.Finite,
  camelcase: Schema.Finite,
  bm25: Schema.Finite,
  dense: Schema.Finite,
  sparse: Schema.Finite,
  importNames: Schema.Finite,
  fileStart: Schema.Finite,
})

/** One value for every channel and file signal. */
export type RankingWeights = typeof RankingWeightsSchema.Type

/**
 * Weights before the signals of a query adjust them. The weight of a file signal is on the scale of
 * the channel weights. Each chunk of a file gets the weighted value of the file on top of its own,
 * see ADR-0033.
 *
 * - `importNames`: BM25 over the names under which other files import this one.
 * - `fileStart`: cosine similarity of the query and the path with the start of the file.
 */
export const BASE_WEIGHTS: RankingWeights = {
  ...PRODUCTION_ROUTER_CONFIG.baseWeights,
  importNames: 0.2,
  fileStart: 0.2,
}

/**
 * How the signals of a query change each weight: the weight is multiplied by `exp(constant +
 * sum(coefficient * signal))`. Fitted by gradient descent on 16 repositories and checked on others,
 * see ADR-0034. Do not edit single values, because they only fit together.
 */
export const SIGNAL_COEFFICIENTS: SignalCoefficients = {
  identity: {
    constant: -0.13,
    identifierLikelihood: 0.15,
    queryLength: -0.19,
    denseConfidence: -0.13,
    bm25Coverage: -0.21,
    camelcaseCoverage: -0.09,
    identityCoverage: -0.55,
    bm25DenseAgreement: 0.16,
    denseSparseAgreement: 0.13,
    ownSeparation: 0.27,
    ownAgreement: 0.16,
    ownGeometry: 0.27,
  },
  camelcase: {
    constant: -0.46,
    identifierLikelihood: 0.33,
    queryLength: -0.37,
    denseConfidence: -0.11,
    bm25Coverage: -0.27,
    camelcaseCoverage: 0.08,
    identityCoverage: 0.31,
    bm25DenseAgreement: 0.07,
    denseSparseAgreement: 0.12,
    ownSeparation: 0.1,
    ownAgreement: 0.29,
    ownGeometry: 0.11,
  },
  bm25: {
    constant: -0.18,
    identifierLikelihood: -0.13,
    queryLength: 0.13,
    denseConfidence: 0,
    bm25Coverage: 1.06,
    camelcaseCoverage: -0.24,
    identityCoverage: -0.49,
    bm25DenseAgreement: 0.1,
    denseSparseAgreement: 0.13,
    ownSeparation: 0.32,
    ownAgreement: -0.16,
    ownGeometry: 0.22,
  },
  dense: {
    constant: -0.3,
    identifierLikelihood: -0.18,
    queryLength: 0.19,
    denseConfidence: -0.05,
    bm25Coverage: -0.6,
    camelcaseCoverage: 0.19,
    identityCoverage: 0.35,
    bm25DenseAgreement: 0.15,
    denseSparseAgreement: -0.09,
    ownSeparation: 0.31,
    ownAgreement: 0.22,
    ownGeometry: 0.12,
  },
  sparse: {
    constant: 0,
    identifierLikelihood: 0.11,
    queryLength: -0.03,
    denseConfidence: 0.07,
    bm25Coverage: 0.43,
    camelcaseCoverage: -0.15,
    identityCoverage: 0.18,
    bm25DenseAgreement: 0.05,
    denseSparseAgreement: 0.06,
    ownSeparation: -0.13,
    ownAgreement: -0.14,
    ownGeometry: -0.04,
  },
  importNames: {
    constant: -0.24,
    identifierLikelihood: 0.07,
    queryLength: 0.02,
    denseConfidence: 0.07,
    bm25Coverage: 0.1,
    camelcaseCoverage: 0.07,
    identityCoverage: 0.04,
    bm25DenseAgreement: -0.01,
    denseSparseAgreement: 0.03,
  },
  fileStart: {
    constant: 0.42,
    identifierLikelihood: -0.35,
    queryLength: 0.24,
    denseConfidence: 0.12,
    bm25Coverage: 0.01,
    camelcaseCoverage: 0.18,
    identityCoverage: -0.1,
    bm25DenseAgreement: -0.52,
    denseSparseAgreement: -0.37,
  },
}
