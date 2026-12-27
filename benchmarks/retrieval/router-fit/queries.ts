import { DEFAULT_CONFIG } from "../../../src/domain/config.js"
import type { RankedChunk } from "../../../src/domain/ports.js"
import {
  BASE_WEIGHTS,
  CHANNEL_NAMES,
  FILE_SIGNAL_NAMES,
  PRODUCTION_ROUTER_CONFIG,
  QUERY_SIGNAL_NAMES,
  type QuerySignalName,
  type SignalCoefficients,
} from "../../../src/domain/retrieval.js"
import { querySignals } from "../../../src/lib/retrieval/evidence-router.js"
import { distributionScores, OPEN_CHANNELS } from "../../../src/lib/retrieval/fusion.js"
import { applyPathWeights, pathWeightsFor } from "../../../src/lib/retrieval/path-weights.js"
import type { WeightSearchSample } from "../evaluation/weight-search.js"

/** The rankings whose weights are fitted: six of chunks, two of files. */
export const RANKING_NAMES = [...CHANNEL_NAMES, "coverage", ...FILE_SIGNAL_NAMES] as const

const SIGNAL_COUNT = QUERY_SIGNAL_NAMES.length

/** Parameters per ranking: one constant, then one coefficient per signal. */
export const PARAMETERS_PER_RANKING = 1 + SIGNAL_COUNT

/** Length of a parameter vector. All zeros are the base weights. */
export const PARAMETER_COUNT = RANKING_NAMES.length * PARAMETERS_PER_RANKING

/** One query with everything that the score of a parameter vector depends on. */
export interface FitQuery {
  readonly repository: string
  /** Repository and question. The forms of one question belong together when resampling. */
  readonly question: string
  readonly form: string
  /** Chunks that at least one channel found. */
  readonly chunkIndexes: readonly number[]
  /** Normalized score of each chunk in each ranking, one chunk after the other. */
  readonly values: Float64Array
  /** Path weight of each chunk with the default settings. It multiplies the fused score. */
  readonly pathWeights: Float64Array
  /** Rankings with results. Only their weights count in the sum that scores are divided by. */
  readonly available: Float64Array
  /** Signals of the query, from -1 to 1. */
  readonly signals: Float64Array
  /** File of each chunk as an index into `fileParts`. */
  readonly files: Int32Array
  /** For each file, one bit per needed part that it satisfies. */
  readonly fileParts: Int32Array
  readonly filePartCount: number
  /** For each chunk, one bit per gold target that it contains. */
  readonly chunkTargets: Int32Array
  readonly targetCount: number
}

const bits = (memberships: readonly boolean[]): number =>
  memberships.reduce((mask, member, index) => mask | (member ? 1 << index : 0), 0)

/** Reduce a collected sample to the numbers of the fit. `needed` has one set of files per part. */
export const toFitQuery = (
  sample: WeightSearchSample,
  needed: readonly ReadonlySet<string>[],
): FitQuery => {
  const { rankings, chunks, targets, coverage, fileRankings, termCoverage } = sample
  if (!coverage || !fileRankings || !termCoverage)
    throw new Error("The fit needs every ranking and signal of a product query")
  if (needed.length > 31 || targets.length > 31) throw new Error("A question has too many parts")
  const valuesOf = (ranking: readonly RankedChunk[], isOpen = false) => {
    const ranked = ranking.slice(0, PRODUCTION_ROUTER_CONFIG.candidateDepth)
    const scores = distributionScores(ranked, isOpen)
    return new Map(ranked.map(({ chunkIndex }, index) => [chunkIndex, scores[index]!]))
  }
  const byChannel = CHANNEL_NAMES.map((channel) =>
    valuesOf(rankings[channel], OPEN_CHANNELS.has(channel)),
  )
  const byChunk = [...byChannel, valuesOf(coverage)]
  const byFile = FILE_SIGNAL_NAMES.map((signal) => {
    const scores = distributionScores(fileRankings[signal])
    return new Map(fileRankings[signal].map(({ file }, index) => [file, scores[index]!]))
  })
  const chunkIndexes = [...new Set(byChannel.flatMap((scores) => [...scores.keys()]))]
  const fileNames = [...new Set(chunkIndexes.map((index) => chunks[index]!.file))]
  const rules = pathWeightsFor(sample.query, DEFAULT_CONFIG)
  const pathWeights = new Map(
    applyPathWeights(
      fileNames.map((file) => ({ file, score: 1 })),
      rules,
    ).map(({ file, pathWeight }) => [file, pathWeight]),
  )
  const fileIds = new Map(fileNames.map((file, index) => [file, index]))
  const signals = querySignals(sample.query, termCoverage)

  return {
    repository: sample.repository,
    question: `${sample.repository}/${sample.intentId}`,
    form: sample.queryKind,
    chunkIndexes,
    values: Float64Array.from(
      chunkIndexes.flatMap((index) => [
        ...byChunk.map((scores) => scores.get(index) ?? 0),
        ...byFile.map((scores) => scores.get(chunks[index]!.file) ?? 0),
      ]),
    ),
    pathWeights: Float64Array.from(chunkIndexes, (index) => pathWeights.get(chunks[index]!.file)!),
    available: Float64Array.from([...byChunk, ...byFile], ({ size }) => (size > 0 ? 1 : 0)),
    signals: Float64Array.from(QUERY_SIGNAL_NAMES, (name) => 2 * signals[name] - 1),
    files: Int32Array.from(chunkIndexes, (index) => fileIds.get(chunks[index]!.file)!),
    fileParts: Int32Array.from(fileNames, (file) => bits(needed.map((part) => part.has(file)))),
    filePartCount: needed.length,
    chunkTargets: Int32Array.from(chunkIndexes, (index) =>
      bits(targets.map((target) => target.has(index))),
    ),
    targetCount: targets.length,
  }
}

/** Fusion weights of one query for a parameter vector. */
export const fitWeights = (parameters: Float64Array, query: FitQuery): Float64Array =>
  Float64Array.from(RANKING_NAMES, (name, ranking) => {
    const offset = ranking * PARAMETERS_PER_RANKING
    let exponent = parameters[offset]!
    for (let signal = 0; signal < SIGNAL_COUNT; signal++)
      exponent += parameters[offset + 1 + signal]! * query.signals[signal]!
    return BASE_WEIGHTS[name] * Math.exp(exponent)
  })

/** Add the gradient of a weight to the gradient of the parameters behind it. */
export const addParameterGradient = (
  gradient: Float64Array,
  query: FitQuery,
  ranking: number,
  exponentGradient: number,
): void => {
  const offset = ranking * PARAMETERS_PER_RANKING
  gradient[offset]! += exponentGradient
  for (let signal = 0; signal < SIGNAL_COUNT; signal++)
    gradient[offset + 1 + signal]! += exponentGradient * query.signals[signal]!
}

const round = (value: number): number => Math.round(value * 100) / 100

/** Rewrite parameters for signals from -1 to 1 as `SIGNAL_COEFFICIENTS` for signals from 0 to 1. */
export const toCoefficients = (parameters: Float64Array): SignalCoefficients => {
  const of = (name: (typeof RANKING_NAMES)[number]) => {
    const offset = RANKING_NAMES.indexOf(name) * PARAMETERS_PER_RANKING
    const own = parameters.subarray(offset + 1, offset + PARAMETERS_PER_RANKING)
    const coefficients = Object.fromEntries(
      QUERY_SIGNAL_NAMES.map((signal, index) => [signal, round(2 * own[index]!)]),
    ) as Record<QuerySignalName, number>
    return {
      constant: round(parameters[offset]! - own.reduce((a, b) => a + b, 0)),
      ...coefficients,
    }
  }
  return {
    identity: of("identity"),
    camelcase: of("camelcase"),
    bm25: of("bm25"),
    dense: of("dense"),
    sparse: of("sparse"),
    coverage: of("coverage"),
    importNames: of("importNames"),
    fileStart: of("fileStart"),
  }
}

/** The inverse of `toCoefficients`, to measure or start from the shipped values. */
export const toParameters = (coefficients: SignalCoefficients): Float64Array =>
  Float64Array.from(
    RANKING_NAMES.flatMap((name) => {
      const { constant, ...signals } = coefficients[name]
      const halves = QUERY_SIGNAL_NAMES.map((signal) => signals[signal] / 2)
      return [constant + halves.reduce((a, b) => a + b, 0), ...halves]
    }),
  )
