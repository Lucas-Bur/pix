import { availableParallelism } from "node:os"

import { describe, expect, it } from "@effect/vitest"

import type { Chunk } from "../../src/domain/chunk.js"
import { FUSION_METHODS } from "../../src/domain/retrieval.js"
import { fuseRankings } from "../../src/lib/retrieval/fusion.js"
import { SEARCH_PRIORITY_PROFILE } from "../retrieval/evaluation/optimization-profiles.js"
import { evaluateCandidate } from "../retrieval/evaluation/prepared-fusion-core.mjs"
import { prepareFusion } from "../retrieval/evaluation/prepared-fusion.js"
import { ROUTER_OBJECTIVES } from "../retrieval/evaluation/types.js"
import {
  fitRecommendedEvidenceRouter,
  fitRecommendedFusionWeights,
  optimizeEvidenceRouter,
  optimizeFusionWeights,
  summarize,
} from "../retrieval/evaluation/weight-search.js"
import {
  createCandidateEvaluationPool,
  createCandidateEvaluationPoolOnQueue,
  createCandidateEvaluationQueue,
  createEvaluationSnapshot,
  evaluateCandidatesSerial,
  getDefaultWorkerCount,
  resolveWorkerCount,
  type EvaluationCandidate,
} from "../retrieval/execution/candidate-evaluation-pool.js"

const chunks: readonly Chunk[] = [0, 1, 2, 3].map((index) => ({
  id: String(index),
  idx: index,
  file: `src/chunk-${index}.ts`,
  startLine: 1,
  endLine: 1,
  startOffset: 0,
  endOffset: 32,
  text: `export function target${index}() { return ${index} }`,
}))

const rankings = {
  identity: [
    { chunkIndex: 0, score: 1 },
    { chunkIndex: 1, score: 0.5 },
  ],
  camelcase: [{ chunkIndex: 1, score: 1 }],
  bm25: [
    { chunkIndex: 2, score: 4 },
    { chunkIndex: 3, score: 1 },
  ],
  dense: [{ chunkIndex: 3, score: 1 }],
  sparse: [],
}

const snapshot = createEvaluationSnapshot([
  {
    evaluator: prepareFusion("dbsf", rankings, 10),
    targets: [new Set([0])],
    chunks,
    sampleWeight: 1,
  },
  {
    evaluator: prepareFusion("dbsf", rankings, 10),
    targets: [new Set([3])],
    chunks,
    sampleWeight: 2,
  },
])

const candidates: readonly EvaluationCandidate[] = [
  { weights: { identity: 1, camelcase: 0, bm25: 0, dense: 0, sparse: 0 } },
  { weights: { identity: 0, camelcase: 0, bm25: 1, dense: 0, sparse: 0 } },
  { weights: { identity: 0, camelcase: 0, bm25: 0, dense: 1, sparse: 0 } },
  {
    weights: [
      { identity: 1, camelcase: 0, bm25: 0, dense: 0, sparse: 0 },
      { identity: 0, camelcase: 0, bm25: 0, dense: 1, sparse: 0 },
    ],
  },
  { weights: { identity: 1, camelcase: 1, bm25: 1, dense: 1, sparse: 1 } },
]

const searchSample = {
  repository: "fixture",
  intentId: "fixture-001",
  queryKind: "identifier" as const,
  groupedFold: 0,
  query: "target0",
  rankings,
  targets: [new Set([0])],
  chunks,
}

const halvingSamples = Array.from({ length: 40 }, (_, index) => ({
  ...searchSample,
  intentId: `fixture-${String(index + 1).padStart(3, "0")}`,
  queryKind: ["identifier", "searchPhrase", "naturalQuestion", "agentTask"][index % 4] as
    | "identifier"
    | "searchPhrase"
    | "naturalQuestion"
    | "agentTask",
}))

const withoutSearchTimings = <
  T extends { readonly searchDiagnostics: { readonly timings: object } },
>(
  result: T,
) => {
  const { timings: _timings, ...searchDiagnostics } = result.searchDiagnostics
  return { ...result, searchDiagnostics }
}

describe("benchmark candidate evaluation pool", () => {
  it("preserves complete rankings and weighted metrics across ties and sparse targets", () => {
    const dense = Array.from({ length: 64 }, (_, i) => ({ chunkIndex: 63 - i, score: 1 }))
    const tied = { ...rankings, dense }
    const samples = [
      { ...searchSample, rankings: tied, targets: [] },
      {
        ...searchSample,
        rankings: tied,
        targets: [new Set([0, 63]), new Set([0]), new Set<number>()],
      },
      {
        ...searchSample,
        rankings: tied,
        targets: [new Set([2, 61])],
        queryKind: "searchPhrase" as const,
      },
    ]
    const disabled = { identity: 0, camelcase: 0, bm25: 0, dense: 0, sparse: 0 }
    const weights = [{ ...disabled, dense: 1 }, disabled, { ...disabled, identity: 1 }]
    for (const method of FUSION_METHODS) {
      const evaluator = prepareFusion(method, tied)
      const inputs = createEvaluationSnapshot(
        samples.map((sample) => ({
          evaluator,
          targets: sample.targets,
          chunks,
          sampleWeight: SEARCH_PRIORITY_PROFILE.queryFormWeights[sample.queryKind],
        })),
      )
      const ranked = evaluator.evaluate(weights[0])
      const results = evaluateCandidatesSerial(
        inputs,
        weights.map((weights) => ({ weights })),
      )
      expect(results).toEqual(weights.map((w) => summarize(samples, w, method)))
      expect(ranked).toEqual(fuseRankings(method, tied, weights[0]))
      expect(ranked).toHaveLength(64)
    }
  })

  it("counts targets beyond rank 50 and stops before the first over-budget chunk", () => {
    const dense = Array.from({ length: 60 }, (_, chunkIndex) => ({
      chunkIndex,
      score: 60 - chunkIndex,
    }))
    const fusion = prepareFusion("rrf", { ...rankings, dense }).snapshot
    const sample = {
      fusion,
      targets: [[51], [52]],
      sampleWeight: 1,
      contextTokens: Array.from({ length: 60 }, (_, i) => (i === 51 ? 4096 : i === 52 ? 1 : 0)),
    }
    const result = evaluateCandidate(
      { samples: [sample] },
      {
        weights: { identity: 0, camelcase: 0, bm25: 0, dense: 1, sparse: 0 },
      },
    )
    expect(result).toMatchObject({
      recallAt50: 0,
      ndcgAt50: 0,
      contextRecallAt4096: 0.5,
      meanReciprocalRank: 1 / 52,
    })
  })

  it("runs holdout and fit-all jobs through one native queue", async () => {
    const candidateQueue = await createCandidateEvaluationQueue({ workerCount: 2 })
    try {
      const [parallelHoldout, parallelFitAll] = await Promise.all([
        optimizeEvidenceRouter(
          "fixture",
          "dbsf",
          "grouped-5-fold",
          "1",
          [searchSample],
          [searchSample],
          SEARCH_PRIORITY_PROFILE,
          {
            workerCount: 0,
            evaluationQueue: candidateQueue,
          },
        ),
        fitRecommendedEvidenceRouter("fixture", "dbsf", [searchSample], SEARCH_PRIORITY_PROFILE, {
          workerCount: 0,
          evaluationQueue: candidateQueue,
        }),
      ])
      const serialHoldout = await optimizeEvidenceRouter(
        "fixture",
        "dbsf",
        "grouped-5-fold",
        "1",
        [searchSample],
        [searchSample],
        SEARCH_PRIORITY_PROFILE,
        { workerCount: 0 },
      )
      const serialFitAll = await fitRecommendedEvidenceRouter(
        "fixture",
        "dbsf",
        [searchSample],
        SEARCH_PRIORITY_PROFILE,
        { workerCount: 0 },
      )

      expect(parallelHoldout.map(withoutSearchTimings)).toEqual(
        serialHoldout.map(withoutSearchTimings),
      )
      expect(parallelFitAll.map(withoutSearchTimings)).toEqual(
        serialFitAll.map(withoutSearchTimings),
      )
      expect(parallelHoldout[0]?.searchDiagnostics.timings.candidateEvaluationMs).toBeGreaterThan(0)
    } finally {
      await candidateQueue.close()
    }
  })

  it("runs the historical halving stage through the worker queue", async () => {
    const candidateQueue = await createCandidateEvaluationQueue({ workerCount: 2 })
    try {
      const parallel = await fitRecommendedEvidenceRouter(
        "fixture",
        "dbsf",
        halvingSamples,
        SEARCH_PRIORITY_PROFILE,
        {
          workerCount: 0,
          evaluationQueue: candidateQueue,
        },
      )
      const serial = await fitRecommendedEvidenceRouter(
        "fixture",
        "dbsf",
        halvingSamples,
        SEARCH_PRIORITY_PROFILE,
        { workerCount: 0 },
      )
      expect(parallel.map(withoutSearchTimings)).toEqual(serial.map(withoutSearchTimings))
      const result = parallel[0]
      if (result === undefined) throw new Error("Missing halving router result")
      expect(result.searchDiagnostics.proxyEvaluations).toBeGreaterThan(0)
      expect(result.searchDiagnostics.proxyPromotions).toBeGreaterThan(0)
    } finally {
      await candidateQueue.close()
    }
  })

  it("derives a bounded default and honors explicit sizing", () => {
    expect(getDefaultWorkerCount()).toBeGreaterThanOrEqual(1)
    expect(getDefaultWorkerCount()).toBeLessThanOrEqual(availableParallelism())
    expect(resolveWorkerCount(0)).toBe(0)
    expect(resolveWorkerCount(3)).toBe(3)
  })

  it("matches serial quality exactly and preserves candidate order", async () => {
    const serial = evaluateCandidatesSerial(snapshot, candidates)
    const pool = await createCandidateEvaluationPool(snapshot, {
      workerCount: 2,
      batchSize: 2,
    })
    try {
      await expect(pool.evaluate(candidates)).resolves.toEqual(serial)
      expect(pool.stats()).toMatchObject({
        mode: "parallel",
        workerCount: 2,
        batchSize: 2,
        batches: 3,
        candidates: candidates.length,
      })
    } finally {
      await pool.close()
    }
    expect(pool.stats().activeWorkerCount).toBe(0)
  })

  it("shares one queue across independent snapshots without changing results", async () => {
    const queue = await createCandidateEvaluationQueue({ workerCount: 2, batchSize: 1 })
    const secondSnapshot = createEvaluationSnapshot([
      {
        evaluator: prepareFusion("dbsf", rankings, 10),
        targets: [new Set([0])],
        chunks,
        sampleWeight: 1,
      },
      {
        evaluator: prepareFusion("dbsf", rankings, 10),
        targets: [new Set([3])],
        chunks,
        sampleWeight: 2,
      },
    ])
    const firstPool = createCandidateEvaluationPoolOnQueue(snapshot, queue)
    const secondPool = createCandidateEvaluationPoolOnQueue(secondSnapshot, queue)
    try {
      const [firstResults, secondResults] = await Promise.all([
        firstPool.evaluate(candidates),
        secondPool.evaluate(candidates),
      ])
      expect(firstResults).toEqual(evaluateCandidatesSerial(snapshot, candidates))
      expect(secondResults).toEqual(evaluateCandidatesSerial(secondSnapshot, candidates))
      expect(queue.activeWorkerCount()).toBe(0)
    } finally {
      await firstPool.close()
      await secondPool.close()
      await queue.close()
    }
  })

  it("rejects an aborted queue request without closing the shared queue", async () => {
    const queue = await createCandidateEvaluationQueue({ workerCount: 2, batchSize: 1 })
    const controller = new AbortController()
    try {
      const pending = queue.evaluate(snapshot, candidates, controller.signal)
      controller.abort()
      await expect(pending).rejects.toThrow("interrupted")
      await expect(queue.evaluate(snapshot, candidates.slice(0, 1))).resolves.toHaveLength(1)
    } finally {
      await queue.close()
    }
  })

  it("keeps worker metrics aligned with canonical summarization", () => {
    const parityRankings = {
      ...rankings,
      dense: [...rankings.dense, { chunkIndex: 99, score: 0.25 }],
    }
    const paritySamples = [
      {
        ...searchSample,
        rankings: parityRankings,
        targets: [new Set([0])],
        queryKind: "identifier" as const,
      },
      {
        ...searchSample,
        intentId: "fixture-002",
        rankings: parityRankings,
        targets: [new Set([3])],
        queryKind: "searchPhrase" as const,
      },
    ]
    const weights = { identity: 1, camelcase: 1, bm25: 1, dense: 1, sparse: 1 }
    const snapshot = createEvaluationSnapshot(
      paritySamples.map((sample) => ({
        evaluator: prepareFusion("dbsf", sample.rankings),
        targets: sample.targets,
        chunks: sample.chunks,
        sampleWeight: SEARCH_PRIORITY_PROFILE.queryFormWeights[sample.queryKind],
      })),
    )

    expect(evaluateCandidatesSerial(snapshot, [{ weights }])[0]).toEqual(
      summarize(paritySamples, weights, "dbsf", SEARCH_PRIORITY_PROFILE),
    )
  })

  it("keeps static fusion fitting serial and parallel paths equivalent", async () => {
    const serial = await fitRecommendedFusionWeights("fixture", "dbsf", [searchSample])
    const parallel = await fitRecommendedFusionWeights(
      "fixture",
      "dbsf",
      [searchSample],
      undefined,
      { workerCount: 2, batchSize: 16 },
    )

    expect(parallel).toEqual(serial)

    const foldResult = await optimizeFusionWeights(
      "fixture",
      "dbsf",
      "grouped-5-fold",
      "1",
      [searchSample],
      [searchSample],
    )
    expect(foldResult.developmentQueries).toBe(1)
  })

  it("retains the serial evidence-router fit path", async () => {
    const result = await fitRecommendedEvidenceRouter("fixture", "dbsf", [searchSample])

    expect(result).toHaveLength(ROUTER_OBJECTIVES.length)
    expect(result.every((candidate) => candidate.fitQuality.recallAt20 >= 0)).toBe(true)
  })

  it("uses serial fallback for a one-worker configuration", async () => {
    const pool = await createCandidateEvaluationPool(snapshot, {
      workerCount: 1,
      batchSize: 2,
    })
    try {
      await expect(pool.evaluate(candidates)).resolves.toEqual(
        evaluateCandidatesSerial(snapshot, candidates),
      )
      expect(pool.stats()).toMatchObject({ mode: "serial", workerCount: 1, batches: 3 })
    } finally {
      await pool.close()
    }
  })

  it("falls back to serial evaluation when worker startup is unavailable", async () => {
    const unavailableWorkerUrl = new URL(
      "../retrieval/execution/candidate-evaluation-worker.mjs",
      import.meta.url,
    )
    unavailableWorkerUrl.pathname += ".missing"
    const pool = await createCandidateEvaluationPool(snapshot, {
      workerCount: 2,
      workerUrl: unavailableWorkerUrl,
      fallbackToSerial: true,
    })
    try {
      expect(pool.mode).toBe("serial")
      await expect(pool.evaluate(candidates)).resolves.toEqual(
        evaluateCandidatesSerial(snapshot, candidates),
      )
    } finally {
      await pool.close()
    }
  })

  it("terminates the pool when a worker reports an evaluation error", async () => {
    const pool = await createCandidateEvaluationPool(snapshot, { workerCount: 2, batchSize: 1 })
    try {
      await expect(pool.evaluate([{ weights: [] }])).rejects.toThrow("Missing weights")
      expect(pool.stats().activeWorkerCount).toBe(0)
    } finally {
      await pool.close()
    }
    await expect(pool.evaluate(candidates)).rejects.toThrow("closed")
  })
})
