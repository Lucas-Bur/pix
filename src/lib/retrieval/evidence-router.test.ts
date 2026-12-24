import { expect, it } from "vitest"

import {
  PRODUCTION_ROUTER_CONFIG,
  QUERY_SIGNAL_NAMES,
  SIGNAL_COEFFICIENTS,
  type ChannelCoefficients,
  type ChannelRankings,
  type EvidenceRouterConfig,
} from "../../domain/retrieval.js"
import { buildRoutingEvidence, learnedWeightFactors, routeWithEvidence } from "./evidence-router.js"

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

it("has one coefficient per signal", () => {
  for (const { signals } of Object.values(SIGNAL_COEFFICIENTS))
    expect(signals).toHaveLength(QUERY_SIGNAL_NAMES.length)
})

it("trusts BM25 more against Dense when the index knows the words of the query", () => {
  const ratio = (bm25Idf: number) => {
    const factors = learnedWeightFactors(
      buildRoutingEvidence("find the target", emptyRankings, {
        bm25Idf,
        identity: 0,
        camelcase: 0,
      }),
    )
    return factors.bm25 / factors.dense
  }
  expect(ratio(1) / ratio(0)).toBeCloseTo(Math.exp(1.06 + 0.6))
})
