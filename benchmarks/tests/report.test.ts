import { expect, it } from "@effect/vitest"

import { SEARCH_PRIORITY_PROFILE } from "../retrieval/evaluation/optimization-profiles.js"
import { renderQuestionTypeReport } from "../retrieval/evaluation/question-type-report.js"
import { renderMarkdownReport } from "../retrieval/evaluation/report.js"
import { routerSearchStrategyFor, type BenchmarkArtifact } from "../retrieval/evaluation/types.js"

const artifact = {
  schemaVersion: 33,
  benchmarkProfile: "smoke",
  scoutSequence: "halton",
  seedHypotheses: false,
  globalScouts: 64,
  localCloudPoints: 0,
  localCloudRadiusLevels: 1,
  optimizationProfile: SEARCH_PRIORITY_PROFILE,
  validationProtocol: {
    selection: "development-only",
    holdouts: ["grouped-5-fold"],
    finalTest: { kind: "untouched-grouped-fold", strategy: "grouped-5-fold", fold: "5" },
  },
  generatedAt: "2026-08-06T00:00:00.000Z",
  searchStrategy: routerSearchStrategyFor("halton"),
  timings: {
    totalDurationMs: 0,
    corpusPreparationDurationMs: 0,
    embeddingDurationMs: 0,
    retrievalDurationMs: 0,
    fusionSearchDurationMs: 0,
    evidenceRouterSearchDurationMs: 0,
    candidateQueueStartupDurationMs: 0,
    candidateQueueShutdownDurationMs: 0,
    artifactSerializationDurationMs: 0,
  },
  chunkConfig: { chunkTokens: 512, overlapLines: 0 },
  contextTokenEstimator: "utf8-bytes-divided-by-four",
  contextBudgets: [2_048, 4_096],
  models: ["fixture-model"],
  repositories: [],
  evaluationCases: [],
  embeddingRuns: [],
  sparseEmbeddingRuns: [],
  measurements: [
    {
      repository: "fixture",
      language: "TypeScript",
      size: "small",
      revision: "abc123",
      model: "fixture-model",
      variant: "rrf",
      questionId: "fixture-1",
      queryKind: "agentTask",
      query: "find target",
      category: "navigation",
      difficulty: "easy",
      groupedFold: 1,
      recallAt5: 1,
      recallAt10: 1,
      recallAt20: 1,
      recallAt50: 1,
      ndcgAt5: 0.5,
      ndcgAt10: 0.6,
      ndcgAt20: 0.7,
      ndcgAt50: 0.8,
      successAt10: true,
      successAt20: true,
      reciprocalRank: 0.5,
      fileRecallAt1: 0.1,
      fileRecallAt5: 0.25,
      fileRecallAt10: 0.75,
      fileRecallAt20: 1,
      fileSuccessAt5: false,
      fileSuccessAt10: false,
      fileSuccessAt20: true,
      goldRanks: [2],
      contextRecall: { "2048": 1, "4096": 1 },
      queryDurationMs: 0,
    },
  ],
  productionRouterSearch: [],
  fusionSearch: [],
  recommendedFusionWeights: [],
  evidenceRouterSearch: [],
  recommendedEvidenceRouters: [],
  promotionEvidence: [],
} satisfies BenchmarkArtifact

it("renders the complete NDCG and direct-objective contract", () => {
  const report = renderMarkdownReport(artifact)

  expect(report).toContain("NDCG@5 | NDCG@10 | NDCG@20 | NDCG@50")
  expect(report).toContain("| 50.0% | 60.0% | 70.0% | 80.0% |")
  expect(report).toContain("`direct` objective selects NDCG@5 first")
  expect(report).toContain("Recall-first direct-ablation")
  expect(report).toContain("reranker-top20")
  expect(report).toContain("reranker-top50")
})

it("renders file-level quality next to the chunk metrics", () => {
  const report = renderMarkdownReport(artifact)

  expect(report).toContain(
    "MRR | File R@1 | File R@5 | File R@10 | File R@20 | File S@5 | File S@10 | File S@20",
  )
  expect(report).toContain("| 0.500 | 10.0% | 25.0% | 75.0% | 100.0% | 0.0% | 0.0% | 100.0% |")
})

it("renders quality and answer ranks by question type", () => {
  const [row] = artifact.measurements
  const typed = { ...row, category: "test-code", queryKind: "naturalQuestion" as const }
  const report = renderQuestionTypeReport({
    schemaVersion: 1,
    generatedAt: artifact.generatedAt,
    totalDurationMs: 1_000,
    models: artifact.models,
    chunkConfig: artifact.chunkConfig,
    repositories: [],
    measurements: [
      { ...typed, variant: "production" },
      { ...typed, variant: "grep", recallAt5: 0, goldRanks: [null] },
    ],
  })

  expect(report).toContain("| test-code | 1 | production | 100.0% |")
  expect(report).toContain("| test-code | 1 | grep | 0.0% |")
  expect(report).toContain("| fixture-1 | find target | 2 | - |")
  expect(report).not.toContain("NaN")
})

it("renders the halving funnel as two cheap waves and one full evaluation", () => {
  const report = renderMarkdownReport({
    ...artifact,
    globalScouts: 512,
    seedHypotheses: true,
    localCloudPoints: 16,
    localCloudRadiusLevels: 2,
    searchStrategy: routerSearchStrategyFor("halton"),
  })

  expect(report).toContain("keep 32 proxy-scored spread survivors")
  expect(report).toContain("16 Sobol points per survivor")
  expect(report).toContain("fully evaluate 256 finalists plus base seeds once")
})
