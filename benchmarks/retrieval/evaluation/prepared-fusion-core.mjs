const cutoffs = [5, 10, 20, 50]
const discounts = Array.from({ length: Math.max(...cutoffs) }, (_, rank) => 1 / Math.log2(rank + 2))
const idealGain = [0]
for (const discount of discounts) idealGain.push(idealGain.at(-1) + discount)

const rankPositions = (matrix, weights, scores, order) => {
  const activeMask =
    Number(weights.identity > 0) |
    (Number(weights.camelcase > 0) << 1) |
    (Number(weights.bm25 > 0) << 2) |
    (Number(weights.dense > 0) << 3) |
    (Number(weights.sparse > 0) << 4)
  order.length = 0
  if (activeMask === 0) return

  for (let position = 0; position < matrix.chunkIndices.length; position++) {
    const available = matrix.presence[position] & activeMask
    if (available === 0) continue
    let score = 0
    if ((available & 1) !== 0) score += weights.identity * matrix.values.identity[position]
    if ((available & 2) !== 0) score += weights.camelcase * matrix.values.camelcase[position]
    if ((available & 4) !== 0) score += weights.bm25 * matrix.values.bm25[position]
    if ((available & 8) !== 0) score += weights.dense * matrix.values.dense[position]
    if ((available & 16) !== 0) score += weights.sparse * matrix.values.sparse[position]
    scores[position] = score
    order.push(position)
  }
  order.sort(
    (left, right) =>
      scores[right] - scores[left] || matrix.chunkIndices[left] - matrix.chunkIndices[right],
  )
}

/** Materialize an independent, complete ranking for callers that retain the results. */
export const evaluatePreparedContributions = (matrix, weights) => {
  const scores = new Float64Array(matrix.chunkIndices.length)
  const order = []
  rankPositions(matrix, weights, scores, order)
  return order.map((position) => ({
    chunkIndex: matrix.chunkIndices[position],
    score: scores[position],
  }))
}

// Only immutable snapshot data is shared. A chunk can satisfy multiple authored targets.
const targetGroups = new WeakMap()
const groupsFor = (targets) => {
  const cached = targetGroups.get(targets)
  if (cached) return cached
  const groups = new Map()
  targets.forEach((target, group) => {
    for (const id of target) {
      const existing = groups.get(id)
      if (existing) existing.push(group)
      else groups.set(id, [group])
    }
  })
  targetGroups.set(targets, groups)
  return groups
}

const accumulateSample = (sample, order, hits, totals) => {
  const { fusion, targets, contextTokens, sampleWeight } = sample
  const groups = groupsFor(targets)
  hits.clear()
  const recall = () => (targets.length === 0 ? 1 : hits.size / targets.length)
  let gain = 0
  let consumed = 0
  let contextRecall
  let reciprocalRank = 0
  let rank = 0
  const visitNext = () => {
    const id = fusion.chunkIndices[order[rank]]
    rank++
    consumed += contextTokens[id] ?? 0
    if (consumed > 4096) contextRecall ??= recall()
    const matched = groups.get(id)
    if (!matched) return
    reciprocalRank ||= 1 / rank
    // Prepared matrices contain one position per unique chunk, even for overlapping targets.
    gain += discounts[rank - 1] ?? 0
    for (const group of matched) hits.add(group)
  }

  for (let cutoff = 0; cutoff < cutoffs.length; cutoff++) {
    const k = cutoffs[cutoff]
    while (rank < Math.min(k, order.length)) visitNext()
    const ideal = idealGain[Math.min(k, groups.size)]
    totals.recall[cutoff] += sampleWeight * recall()
    totals.ndcg[cutoff] += sampleWeight * (ideal === 0 ? 0 : gain / ideal)
  }
  // Both context recall and the first relevant chunk may need ranks beyond 50.
  while (rank < order.length && (contextRecall === undefined || reciprocalRank === 0)) {
    visitNext()
  }
  totals.contextRecall += sampleWeight * (contextRecall ?? recall())
  totals.meanReciprocalRank += sampleWeight * reciprocalRank
}

/** Evaluate one candidate with invocation-local scratch space reused across its samples. */
export const evaluateCandidate = (snapshot, candidate) => {
  const totals = {
    recall: [0, 0, 0, 0],
    ndcg: [0, 0, 0, 0],
    contextRecall: 0,
    meanReciprocalRank: 0,
  }
  const order = []
  const hits = new Set()
  let scores = new Float64Array(0)
  let totalWeight = 0
  for (let sampleIndex = 0; sampleIndex < snapshot.samples.length; sampleIndex++) {
    const sample = snapshot.samples[sampleIndex]
    if (sample.sampleWeight <= 0) continue
    const weights = Array.isArray(candidate.weights)
      ? candidate.weights[sampleIndex]
      : candidate.weights
    if (weights === undefined) throw new Error(`Missing weights for sample ${sampleIndex}`)
    const size = sample.fusion.chunkIndices.length
    if (scores.length < size) scores = new Float64Array(size)
    rankPositions(sample.fusion, weights, scores, order)
    accumulateSample(sample, order, hits, totals)
    totalWeight += sample.sampleWeight
  }

  const divisor = totalWeight || 1
  const { recall, ndcg, contextRecall, meanReciprocalRank } = totals
  return {
    recallAt5: recall[0] / divisor,
    recallAt10: recall[1] / divisor,
    recallAt20: recall[2] / divisor,
    recallAt50: recall[3] / divisor,
    ndcgAt5: ndcg[0] / divisor,
    ndcgAt10: ndcg[1] / divisor,
    ndcgAt20: ndcg[2] / divisor,
    ndcgAt50: ndcg[3] / divisor,
    contextRecallAt4096: contextRecall / divisor,
    meanReciprocalRank: meanReciprocalRank / divisor,
  }
}
