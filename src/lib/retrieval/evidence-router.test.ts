import { expect, it } from "vitest"

import {
  PRODUCTION_ROUTER_CONFIG,
  type ChannelCoefficients,
  type ChannelRankings,
  type EvidenceRouterConfig,
} from "../../domain/retrieval.js"
import { buildRoutingEvidence, productionWeights, routeWithEvidence } from "./evidence-router.js"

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
  const evidence = buildRoutingEvidence("target", emptyRankings)
  const channel = (scoreSeparation: number, pairwiseAgreement: number, confidence: number) => ({
    ...evidence.channels.dense,
    scoreSeparation,
    pairwiseAgreement,
    scoreGeometry: { ...evidence.channels.dense.scoreGeometry, confidence },
  })
  // Every signal has another value, so mixing up two of them changes the result.
  const weights = productionWeights({
    ...evidence,
    identifierLikelihood: 1,
    queryLengthSignal: 0.5,
    denseConfidence: { ...evidence.denseConfidence, confidence: 0.31 },
    termCoverage: { bm25Idf: 0.83, camelcase: 0.47, identity: 0.62 },
    pairwiseAgreement: { ...evidence.pairwiseAgreement, bm25Dense: 0.13, denseSparse: 0.29 },
    channels: {
      identity: channel(0.11, 0.21, 0.35),
      camelcase: channel(0.12, 0.22, 0.36),
      bm25: channel(0.14, 0.23, 0.37),
      dense: channel(0.16, 0.24, 0.38),
      sparse: channel(0.17, 0.26, 0.39),
    },
  })
  const expected = {
    identity: 0.95015,
    camelcase: 0.249556,
    bm25: 0.357724,
    dense: 0.637118,
    sparse: 0.397805,
    importNames: 0.20197,
    fileStart: 0.217352,
  }
  expect(Object.keys(weights)).toEqual(Object.keys(expected))
  for (const [name, value] of Object.entries(expected))
    expect(Object.entries(weights)).toContainEqual([name, expect.closeTo(value, 5)])
})
