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

/** Raw score of a chunk in each ranking that has it or its file. */
export const ChannelScoresSchema = Schema.Struct({
  identity: ChannelScore,
  camelcase: ChannelScore,
  bm25: ChannelScore,
  dense: ChannelScore,
  sparse: ChannelScore,
  coverage: ChannelScore,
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

/** Signals of a query, each from 0 to 1. */
export const QUERY_SIGNAL_NAMES = ["identifierLikelihood", "bm25Coverage"] as const

/** Name of one signal of a query. */
export type QuerySignalName = (typeof QUERY_SIGNAL_NAMES)[number]

/**
 * Value of each signal for one query.
 *
 * - `identifierLikelihood`: 1 for a query without spaces, such as a single name.
 * - `bm25Coverage`: share of the words of the query that the index knows, weighted by IDF.
 */
export type QuerySignals = Readonly<Record<QuerySignalName, number>>

/** One value for every ranking: the channels, coverage, and the file signals. */
export const RankingWeightsSchema = Schema.Struct({
  identity: Schema.Finite,
  camelcase: Schema.Finite,
  bm25: Schema.Finite,
  dense: Schema.Finite,
  sparse: Schema.Finite,
  coverage: Schema.Finite,
  importNames: Schema.Finite,
  fileStart: Schema.Finite,
})

/** One value for every ranking: the channels, coverage, and the file signals. */
export type RankingWeights = typeof RankingWeightsSchema.Type

/** Constant and coefficients of each weight. */
export type SignalCoefficients = Readonly<
  Record<keyof RankingWeights, Readonly<Record<"constant" | QuerySignalName, number>>>
>

/**
 * Weights before the signals of a query adjust them, all on the same scale. Each chunk of a file
 * gets the weighted value of the file on top of its own, see ADR-0033.
 *
 * - `coverage`: how much of the query the chunk and its path contain, see ADR-0038.
 * - `importNames`: BM25 over the names under which other files import this one.
 * - `fileStart`: cosine similarity of the query and the path with the start of the file.
 */
export const BASE_WEIGHTS: RankingWeights = {
  ...PRODUCTION_ROUTER_CONFIG.baseWeights,
  coverage: 0.2,
  importNames: 0.2,
  fileStart: 0.2,
}

/**
 * How the signals of a query change each weight: the weight is multiplied by `exp(constant +
 * sum(coefficient * signal))`. Fitted by gradient descent on 21 repositories and checked on five
 * others, see ADR-0038. Do not edit single values, because they only fit together.
 */
export const SIGNAL_COEFFICIENTS: SignalCoefficients = {
  identity: { constant: -0.25, identifierLikelihood: 0.32, bm25Coverage: -0.43 },
  camelcase: { constant: -0.19, identifierLikelihood: 0.31, bm25Coverage: -0.14 },
  bm25: { constant: -0.17, identifierLikelihood: 0.15, bm25Coverage: 0.18 },
  dense: { constant: 0.67, identifierLikelihood: -0.16, bm25Coverage: -1.17 },
  sparse: { constant: -0.3, identifierLikelihood: 0.48, bm25Coverage: 0.29 },
  coverage: { constant: 0.28, identifierLikelihood: -0.48, bm25Coverage: 0.95 },
  importNames: { constant: -0.16, identifierLikelihood: 0.15, bm25Coverage: 0.06 },
  fileStart: { constant: 0.55, identifierLikelihood: -0.78, bm25Coverage: 0.27 },
}
