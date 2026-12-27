import { expect, it } from "vitest"

import {
  BASE_WEIGHTS,
  PRODUCTION_ROUTER_CONFIG,
  SIGNAL_COEFFICIENTS,
  type ChannelCoefficients,
  type ChannelRankings,
  type EvidenceRouterConfig,
} from "../../domain/retrieval.js"
import {
  buildRoutingEvidence,
  productionWeights,
  querySignals,
  routeWithEvidence,
} from "./evidence-router.js"

const zeroCoefficients: ChannelCoefficients = {
  identity: 0,
  camelcase: 0,
  bm25: 0,
  dense: 0,
  sparse: 0,
}

const emptyRankings: ChannelRankings = {
  identity: [],
  camelcase: [],
  bm25: [],
  dense: [],
  sparse: [],
}

it("reports channel availability and observable query evidence", () => {
  const evidence = buildRoutingEvidence("find the target", {
    ...emptyRankings,
    dense: [
      { chunkIndex: 0, score: 1 },
      { chunkIndex: 1, score: 0.1 },
    ],
  })

  expect(evidence.tokenCount).toBe(3)
  expect(evidence.channels.dense.available).toBe(true)
  expect(evidence.channels.identity.available).toBe(false)
  expect(evidence.denseConfidence.confidence).toBeGreaterThan(0)
})

it("does not route unavailable channels and applies bounded influences", () => {
  const config: EvidenceRouterConfig = {
    ...PRODUCTION_ROUTER_CONFIG,
    baseWeights: { ...PRODUCTION_ROUTER_CONFIG.baseWeights, dense: 1 },
    scoreInfluence: { ...zeroCoefficients, dense: 1 },
    geometryInfluence: zeroCoefficients,
    termCoverageInfluence: zeroCoefficients,
    pairwiseAgreementInfluence: zeroCoefficients,
    denseConfidenceInfluence: zeroCoefficients,
    identifierInfluence: zeroCoefficients,
    queryLengthInfluence: zeroCoefficients,
  }
  const weights = routeWithEvidence(
    buildRoutingEvidence("find target", {
      ...emptyRankings,
      dense: [
        { chunkIndex: 0, score: 1 },
        { chunkIndex: 1, score: 0.1 },
      ],
    }),
    config,
  )

  expect(weights.identity).toBe(0)
  expect(weights.dense).toBeGreaterThan(0)
  expect(Object.values(weights).every((weight) => Number.isFinite(weight) && weight >= 0)).toBe(
    true,
  )
})

it("adjusts every weight by its own coefficients and signals", () => {
  // Both signals have another value, so mixing them up changes the result.
  const signals = { identifierLikelihood: 1, bm25Coverage: 0.83 }
  for (const [name, weight] of Object.entries(productionWeights(signals))) {
    const { constant, identifierLikelihood, bm25Coverage } =
      SIGNAL_COEFFICIENTS[name as keyof typeof SIGNAL_COEFFICIENTS]
    expect(weight).toBeCloseTo(
      BASE_WEIGHTS[name as keyof typeof BASE_WEIGHTS] *
        Math.exp(constant + identifierLikelihood + 0.83 * bm25Coverage),
    )
  }
  expect(querySignals("runQuery", { bm25Idf: 0.4 })).toEqual({
    identifierLikelihood: 1,
    bm25Coverage: 0.4,
  })
  expect(querySignals("run query", { bm25Idf: 0.4 }).identifierLikelihood).toBe(0)
})
