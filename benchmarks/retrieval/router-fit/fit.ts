import { Array } from "effect"

import { minimize } from "./minimize.js"
import { addLoss, measure, type FitQuality } from "./objective.js"
import { PARAMETER_COUNT, PARAMETERS_PER_RANKING, RANKING_NAMES, type FitQuery } from "./queries.js"

/** Pull towards the base weights. Chosen on repositories that were left out of the fit. */
const PENALTY = 0.003

/** Only ratios of weights matter, so one constant is fixed. */
const FIXED_PARAMETER = RANKING_NAMES.indexOf("dense") * PARAMETERS_PER_RANKING

/** Random numbers from 0 to 1 that are the same in every run (mulberry32). */
const randomFrom = (seed: number) => {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

const resample = <A>(items: readonly A[], random: () => number): readonly A[] =>
  items.map(() => items[Math.floor(random() * items.length)]!)

const average = (vectors: readonly Float64Array[]): Float64Array =>
  Float64Array.from(
    vectors[0]!,
    (_, index) => Array.reduce(vectors, 0, (sum, v) => sum + v[index]!) / vectors.length,
  )

/** Queries of one repository, grouped by question. */
type Repository = readonly (readonly FitQuery[])[]

const groupQueries = (queries: readonly FitQuery[]): readonly Repository[] =>
  Object.values(Array.groupBy(queries, ({ repository }) => repository)).map((own) =>
    Object.values(Array.groupBy(own, ({ question }) => question)),
  )

/** One fit. Every repository counts the same, however many questions it has. */
const fitOnce = (repositories: readonly Repository[]): Float64Array => {
  const shares = new Map<FitQuery, number>()
  for (const repository of repositories) {
    const queries = repository.flat()
    const share = 1 / repositories.length / queries.length
    for (const query of queries) shares.set(query, (shares.get(query) ?? 0) + share)
  }
  return minimize((parameters, gradient) => {
    let loss = 0
    for (const [query, share] of shares) loss += addLoss(parameters, query, share, gradient)
    for (const [index, value] of parameters.entries()) {
      loss += PENALTY * value ** 2
      gradient[index]! += 2 * PENALTY * value
    }
    gradient[FIXED_PARAMETER] = 0
    return loss
  }, new Float64Array(PARAMETER_COUNT))
}

/** Mean of fits to resampled repositories and questions, so that no single one decides a value. */
export const fitRouter = (queries: readonly FitQuery[], fits: number, seed = 1): Float64Array => {
  const random = randomFrom(seed)
  const repositories = groupQueries(queries)
  return average(
    Array.makeBy(fits, () =>
      fitOnce(resample(repositories, random).map((questions) => resample(questions, random))),
    ),
  )
}

const QUALITY_NAMES = ["objective", "files5", "all5", "files10", "ndcg20", "first"] as const

/** Mean difference between two parameter vectors for every measure. */
export const meanGain = (
  queries: readonly FitQuery[],
  parameters: Float64Array,
  baseline = new Float64Array(PARAMETER_COUNT),
): FitQuality => {
  const pairs = queries.map(
    (query) => [measure(parameters, query), measure(baseline, query)] as const,
  )
  const mean = (name: keyof FitQuality) =>
    pairs.reduce((sum, [after, before]) => sum + after[name] - before[name], 0) / pairs.length
  return Object.fromEntries(QUALITY_NAMES.map((name) => [name, mean(name)])) as Record<
    keyof FitQuality,
    number
  >
}

/** Gain on one repository that was left out of the fit. */
export interface HeldOutGain {
  readonly repository: string
  readonly queries: number
  readonly gain: FitQuality
}

/** Fit once without each repository and measure on that one. */
export const leaveOneOut = (queries: readonly FitQuery[], fits: number): readonly HeldOutGain[] =>
  Array.dedupe(queries.map(({ repository }) => repository)).map((repository, index) => {
    const own = queries.filter((query) => query.repository === repository)
    const others = queries.filter((query) => query.repository !== repository)
    return {
      repository,
      queries: own.length,
      gain: meanGain(own, fitRouter(others, fits, index + 1)),
    }
  })
