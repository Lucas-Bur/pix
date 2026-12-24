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

/**
 * Weights of the signals that rank whole files, on the scale of the channel weights above. Each
 * chunk of a file gets the weighted value of the file on top of its own. See ADR-0033.
 *
 * - `importNames`: BM25 over the names under which other files import this one.
 * - `fileStart`: cosine similarity of the query and the path with the start of the file.
 */
export const FILE_SIGNAL_WEIGHTS: Readonly<Record<FileSignalName, number>> = {
  importNames: 0.2,
  fileStart: 0.2,
}

/** One ranked list of files for every file signal. */
export type FileRankings = Readonly<Record<FileSignalName, readonly RankedFile[]>>

/** Signals of a query, each from 0 to 1, in the order of the columns of `SIGNAL_COEFFICIENTS`. */
export const QUERY_SIGNAL_NAMES = [
  "identifierLikelihood",
  "queryLength",
  "denseConfidence",
  "bm25Coverage",
  "camelcaseCoverage",
  "identityCoverage",
  "bm25DenseAgreement",
  "denseSparseAgreement",
  "ownSeparation",
  "ownAgreement",
  "ownGeometry",
] as const

/** Name of one query signal. The `own` signals describe the channel whose weight is adjusted. */
export type QuerySignalName = (typeof QUERY_SIGNAL_NAMES)[number]

/** Name of a channel or a file signal, which all have a weight. */
export type WeightName = ChannelName | FileSignalName

/**
 * How the signals of a query change each weight: the weight is multiplied by `exp(constant +
 * sum(coefficient * signal))`. Fitted by gradient descent on 16 repositories and checked on others,
 * see ADR-0034. Do not edit single values, because they only fit together.
 */
export const SIGNAL_COEFFICIENTS: Readonly<
  Record<WeightName, { readonly constant: number; readonly signals: readonly number[] }>
> = {
  identity: {
    constant: -0.13,
    signals: [0.15, -0.19, -0.13, -0.21, -0.09, -0.55, 0.16, 0.13, 0.27, 0.16, 0.27],
  },
  camelcase: {
    constant: -0.46,
    signals: [0.33, -0.37, -0.11, -0.27, 0.08, 0.31, 0.07, 0.12, 0.1, 0.29, 0.11],
  },
  bm25: {
    constant: -0.18,
    signals: [-0.13, 0.13, 0, 1.06, -0.24, -0.49, 0.1, 0.13, 0.32, -0.16, 0.22],
  },
  dense: {
    constant: -0.3,
    signals: [-0.18, 0.19, -0.05, -0.6, 0.19, 0.35, 0.15, -0.09, 0.31, 0.22, 0.12],
  },
  sparse: {
    constant: 0,
    signals: [0.11, -0.03, 0.07, 0.43, -0.15, 0.18, 0.05, 0.06, -0.13, -0.14, -0.04],
  },
  importNames: {
    constant: -0.24,
    signals: [0.07, 0.02, 0.07, 0.1, 0.07, 0.04, -0.01, 0.03, 0, 0, 0],
  },
  fileStart: {
    constant: 0.42,
    signals: [-0.35, 0.24, 0.12, 0.01, 0.18, -0.1, -0.52, -0.37, 0, 0, 0],
  },
}
