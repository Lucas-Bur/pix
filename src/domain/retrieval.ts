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
 * Weights that every query uses. They were fitted for all Dense models of the menu at once. The
 * evidence signals have no influence. See ADR-0032.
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
