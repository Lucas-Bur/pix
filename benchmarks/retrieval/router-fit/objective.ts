import { addParameterGradient, fitWeights, RANKING_NAMES, type FitQuery } from "./queries.js"

const RANKINGS = RANKING_NAMES.length

/** Quality of one query, or a mean over queries, each from 0 to 100. */
export interface FitQuality {
  /** Weighted sum of the other values. */
  readonly objective: number
  /** Share of the needed files among the first five files. */
  readonly files5: number
  /** Whether all needed files are among the first five files. */
  readonly all5: number
  /** Share of the needed files among the first ten files. */
  readonly files10: number
  /** NDCG@20 of the chunks, with one gain per gold target. */
  readonly ndcg20: number
  /** Whether the first file is a needed one. */
  readonly first: number
}

/** Weights of the objective. They are a choice, not a measurement, and add up to one. */
const OBJECTIVE = { files5: 0.3, all5: 0.15, files10: 0.25, ndcg20: 0.2, first: 0.1 }

const bitCount = (mask: number): number => {
  let count = 0
  for (let rest = mask; rest !== 0; rest &= rest - 1) count++
  return count
}

/** Score of every chunk, on the scale of the product. */
const scoreChunks = (query: FitQuery, weights: Float64Array) => {
  let sum = 0
  for (let ranking = 0; ranking < RANKINGS; ranking++)
    sum += weights[ranking]! * query.available[ranking]!
  const scores = new Float64Array(query.chunkIndexes.length)
  for (let chunk = 0; chunk < scores.length; chunk++) {
    let score = 0
    for (let ranking = 0; ranking < RANKINGS; ranking++)
      score += weights[ranking]! * query.values[chunk * RANKINGS + ranking]!
    scores[chunk] = (query.pathWeights[chunk]! * score) / sum
  }
  return { scores, sum }
}

/** Order of the chunks as positions in `chunkIndexes`, with the tie rule of the product. */
export const rankChunks = (parameters: Float64Array, query: FitQuery): readonly number[] => {
  const { scores } = scoreChunks(query, fitWeights(parameters, query))
  return Array.from(scores, (_, chunk) => chunk).sort(
    (left, right) =>
      scores[right]! - scores[left]! || query.chunkIndexes[left]! - query.chunkIndexes[right]!,
  )
}

/** Exact quality of one query. */
export const measure = (parameters: Float64Array, query: FitQuery): FitQuality => {
  const ranked = rankChunks(parameters, query)
  const files = [...new Set(ranked.map((chunk) => query.files[chunk]!))].slice(0, 10)
  const found = (depth: number): number =>
    bitCount(files.slice(0, depth).reduce((mask, file) => mask | query.fileParts[file]!, 0))
  let seen = 0
  let gain = 0
  let ideal = 0
  for (let rank = 0; rank < 20; rank++) {
    const targets = query.chunkTargets[ranked[rank] ?? -1] ?? 0
    if (targets & ~seen) gain += 1 / Math.log2(rank + 2)
    seen |= targets
    if (rank < query.targetCount) ideal += 1 / Math.log2(rank + 2)
  }
  const quality = {
    files5: (100 * found(5)) / query.filePartCount,
    all5: found(5) === query.filePartCount ? 100 : 0,
    files10: (100 * found(10)) / query.filePartCount,
    ndcg20: (100 * gain) / ideal,
    first: found(1) > 0 ? 100 : 0,
  }
  return {
    ...quality,
    objective:
      OBJECTIVE.files5 * quality.files5 +
      OBJECTIVE.all5 * quality.all5 +
      OBJECTIVE.files10 * quality.files10 +
      OBJECTIVE.ndcg20 * quality.ndcg20 +
      OBJECTIVE.first * quality.first,
  }
}

const sigmoid = (value: number): number => 1 / (1 + Math.exp(-value))

/** How sharply a score difference counts as a lost place. With 50, a lead of 0.05 counts as 0.92. */
const SHARPNESS = 50

/** Smooth gain of a needed file at `rank` files behind the first one, and its derivative. */
const gainAt = (rank: number): readonly [gain: number, slope: number] => {
  const top5 = sigmoid((4.5 - rank) / 1.5)
  const top10 = sigmoid((9.5 - rank) / 2.5)
  const discount = Math.log2(2 + rank)
  const near = OBJECTIVE.files5 + OBJECTIVE.all5 + OBJECTIVE.first
  return [
    near * top5 + OBJECTIVE.files10 * top10 + OBJECTIVE.ndcg20 / discount,
    (-near * top5 * (1 - top5)) / 1.5 -
      (OBJECTIVE.files10 * top10 * (1 - top10)) / 2.5 -
      OBJECTIVE.ndcg20 / (discount ** 2 * (2 + rank) * Math.LN2),
  ]
}

/** Best chunk of every file, because it decides the place of the file. */
const bestChunks = (query: FitQuery, scores: Float64Array): Int32Array => {
  const best = new Int32Array(query.fileParts.length).fill(-1)
  for (let chunk = 0; chunk < scores.length; chunk++) {
    const file = query.files[chunk]!
    if (best[file]! < 0 || scores[chunk]! > scores[best[file]!]!) best[file] = chunk
  }
  return best
}

/** Best chunk of the needed files of one part, or undefined when no ranking has one. */
const bestOfPart = (query: FitQuery, part: number, best: Int32Array, scores: Float64Array) =>
  Array.from(best)
    .filter((_, file) => (query.fileParts[file]! >> part) & 1)
    .reduce<number | undefined>(
      (winner, chunk) =>
        winner === undefined || scores[chunk]! > scores[winner]! ? chunk : winner,
      undefined,
    )

/** Smooth number of other files in front of a chunk, and its derivative by each weight. */
const placeOf = (
  query: FitQuery,
  winner: number,
  best: Int32Array,
  { scores, sum }: ReturnType<typeof scoreChunks>,
) => {
  let rank = 0
  const slope = new Float64Array(RANKINGS)
  for (const [file, chunk] of best.entries()) {
    // Another needed file in front is no loss.
    if (query.fileParts[file] !== 0) continue
    const lead = scores[chunk]! - scores[winner]!
    const ahead = sigmoid(SHARPNESS * lead)
    if (ahead < 1e-6) continue
    rank += ahead
    const steepness = (SHARPNESS * ahead * (1 - ahead)) / sum
    for (let ranking = 0; ranking < RANKINGS; ranking++)
      slope[ranking]! +=
        steepness *
        (query.pathWeights[chunk]! * query.values[chunk * RANKINGS + ranking]! -
          query.pathWeights[winner]! * query.values[winner * RANKINGS + ranking]! -
          lead * query.available[ranking]!)
  }
  return { rank, slope }
}

/**
 * Smooth version of the objective as a loss from 0 to 1. A sorted list has no useful gradient, so
 * the place of a needed file is the number of other files in front of it, and a file with almost
 * the same score counts as half. Adds the gradient to `gradient`.
 */
export const addLoss = (
  parameters: Float64Array,
  query: FitQuery,
  share: number,
  gradient: Float64Array,
): number => {
  const weights = fitWeights(parameters, query)
  const scored = scoreChunks(query, weights)
  const best = bestChunks(query, scored.scores)
  const weightGradient = new Float64Array(RANKINGS)
  let loss = 0
  for (let part = 0; part < query.filePartCount; part++) {
    const partShare = share / query.filePartCount
    loss += partShare
    const winner = bestOfPart(query, part, best, scored.scores)
    if (winner === undefined) continue
    const place = placeOf(query, winner, best, scored)
    const [gain, slope] = gainAt(place.rank)
    loss -= partShare * gain
    for (let ranking = 0; ranking < RANKINGS; ranking++)
      weightGradient[ranking]! -= partShare * slope * place.slope[ranking]!
  }
  for (let ranking = 0; ranking < RANKINGS; ranking++)
    addParameterGradient(gradient, query, ranking, weightGradient[ranking]! * weights[ranking]!)
  return loss
}
