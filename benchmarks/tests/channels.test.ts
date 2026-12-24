import { describe, expect, it } from "@effect/vitest"

import type { Chunk } from "../../src/domain/chunk.js"
import { buildBm25Index } from "../../src/lib/retrieval/bm25.js"
import {
  buildQueryTermCoverage,
  buildRoutingEvidence,
  routeWithEvidence,
} from "../../src/lib/retrieval/evidence-router.js"
import { fuseRankings } from "../../src/lib/retrieval/fusion.js"
import { buildIdentifierIndex } from "../../src/lib/retrieval/identifier-index.js"
import { buildImportNameIndex } from "../../src/lib/retrieval/import-names.js"
import type { PreparedCorpus } from "../retrieval/corpus/prepare.js"
import { grepTerms, rankGrep } from "../retrieval/evaluation/grep.js"
import {
  contextRecallAtBudget,
  fileRecallAt,
  neededFiles,
  groupedFiles,
  normalizedDiscountedCumulativeGain,
  recallAt,
  reciprocalRank,
  resolveGoldTargets,
} from "../retrieval/evaluation/metrics.js"
import { prepareFusion } from "../retrieval/evaluation/prepared-fusion.js"
import {
  fuseProduction,
  fuseVariant,
  rankLexicalChannels,
  RETRIEVAL_VARIANTS,
} from "../retrieval/evaluation/ranking.js"
import { emptyRouterConfig } from "../retrieval/evaluation/router-search/config-space.js"
import { compareObjectiveQuality } from "../retrieval/evaluation/router-search/objectives.js"
import { ROUTER_OBJECTIVES, type QualitySummary } from "../retrieval/evaluation/types.js"
import {
  optimizeEvidenceRouter,
  selectEligibleCandidate,
  selectObjectiveArchiveCandidates,
} from "../retrieval/evaluation/weight-search.js"

const texts = [
  "export function loadProjectConfiguration() { return config }",
  "export function loadProjectCache() { return cache }",
  "quasar ledger retries failed payment transactions",
  "session authentication user identity verification",
]

const chunks: readonly Chunk[] = texts.map((text, index) => ({
  id: String(index),
  idx: index,
  file: `src/chunk-${index}.ts`,
  startLine: 1,
  endLine: 1,
  startOffset: 0,
  endOffset: text.length,
  text,
}))

const identifiers = [
  { name: "loadProjectConfiguration", kind: "function" as const, chunkIndex: 0 },
  { name: "loadProjectCache", kind: "function" as const, chunkIndex: 1 },
]

const corpus: PreparedCorpus = {
  chunks,
  bm25Index: buildBm25Index(chunks.map((chunk, index) => ({ index, text: chunk.text }))),
  identifierIndex: buildIdentifierIndex(identifiers),
  importNames: buildImportNameIndex([]),
  identifiersByChunk: new Map([
    [0, new Set(["loadprojectconfiguration"])],
    [1, new Set(["loadprojectcache"])],
    [2, new Set<string>()],
    [3, new Set<string>()],
  ]),
  preparationDurationMs: 0,
}

const zeroChannelCoefficients = { identity: 0, camelcase: 0, bm25: 0, dense: 0, sparse: 0 }

const makeEvidenceRouterSamples = () => {
  const ranked = (target: number, offset: number, separated: boolean) =>
    Array.from({ length: separated ? 20 : 30 }, (_, rank) => ({
      chunkIndex: rank === 19 && separated ? target : offset + rank,
      score: separated && rank === 0 ? 10 : 1,
    }))
  const evidenceChunks = Array.from({ length: 100 }, (_, index) => ({
    ...chunks[0],
    id: String(index),
    idx: index,
    file: `src/evidence-${index}.ts`,
  }))
  return [
    {
      repository: "fixture",
      intentId: "fixture-bm25",
      queryKind: "searchPhrase" as const,
      groupedFold: 0,
      query: "find lexical target",
      rankings: {
        identity: [],
        camelcase: [],
        bm25: ranked(90, 0, true),
        dense: ranked(90, 30, false),
        sparse: [],
      },
      targets: [new Set([90])],
      chunks: evidenceChunks,
    },
    {
      repository: "fixture",
      intentId: "fixture-dense",
      queryKind: "naturalQuestion" as const,
      groupedFold: 1,
      query: "find semantic target",
      rankings: {
        identity: [],
        camelcase: [],
        bm25: ranked(91, 0, false),
        dense: ranked(91, 30, true),
        sparse: [],
      },
      targets: [new Set([91])],
      chunks: evidenceChunks,
    },
  ]
}

const selectTop20Router = <T extends { readonly objective: string }>(results: readonly T[]): T => {
  const result = results.find((candidate) => candidate.objective === "reranker-top20")
  if (result === undefined) throw new Error("Missing reranker-top20 router objective")
  return result
}

const withoutSearchTimings = <
  T extends { readonly searchDiagnostics: { readonly timings: object } },
>(
  result: T,
) => {
  const { timings: _timings, ...searchDiagnostics } = result.searchDiagnostics
  return { ...result, searchDiagnostics }
}

describe("retrieval benchmark fixture", () => {
  it("covers the benchmark's five-channel retrieval variants", () => {
    expect(new Set(RETRIEVAL_VARIANTS).size).toBe(23)
  })

  it("isolates the exact identity channel without prefix false positives", () => {
    const channels = rankLexicalChannels("loadProjectConfiguration", corpus)
    expect(channels.identity.map((entry) => entry.chunkIndex)).toEqual([0])
    expect(channels.identity.some((entry) => entry.chunkIndex === 1)).toBe(false)
  })

  it("ranks the identifier matching both constituent words first", () => {
    const channels = rankLexicalChannels("project configuration", corpus)
    expect(channels.camelcase[0].chunkIndex).toBe(0)
    expect(channels.camelcase[0].score).toBe(2)
  })

  it("finds rare lexical terms through BM25", () => {
    const channels = rankLexicalChannels("quasar ledger", corpus)
    expect(channels.bm25[0].chunkIndex).toBe(2)
  })

  it("downweights an ambiguous channel using scale-independent ranking evidence", () => {
    const rankings = {
      identity: [],
      camelcase: [],
      bm25: [
        { chunkIndex: 0, score: 10 },
        { chunkIndex: 1, score: 1 },
      ],
      dense: [
        { chunkIndex: 2, score: 0.51 },
        { chunkIndex: 3, score: 0.5 },
      ],
      sparse: [],
    }
    const evidence = buildRoutingEvidence("find project configuration", rankings)
    const weights = routeWithEvidence(evidence, {
      baseWeights: { identity: 0, camelcase: 0, bm25: 1, dense: 1, sparse: 0 },
      scoreInfluence: { ...zeroChannelCoefficients, bm25: 1, dense: 1 },
      geometryInfluence: zeroChannelCoefficients,
      termCoverageInfluence: zeroChannelCoefficients,
      pairwiseAgreementInfluence: zeroChannelCoefficients,
      denseConfidenceInfluence: zeroChannelCoefficients,
      identifierInfluence: zeroChannelCoefficients,
      queryLengthInfluence: zeroChannelCoefficients,
    })

    expect(evidence.channels.bm25.scoreSeparation).toBeGreaterThan(
      evidence.channels.dense.scoreSeparation,
    )
    expect(weights.bm25).toBeGreaterThan(weights.dense)
  })

  it("applies query-length evidence differently to each channel", () => {
    const rankings = {
      identity: [{ chunkIndex: 0, score: 1 }],
      camelcase: [],
      bm25: [],
      dense: [{ chunkIndex: 1, score: 1 }],
      sparse: [],
    }
    const config = {
      baseWeights: { identity: 1, camelcase: 0, bm25: 0, dense: 1, sparse: 0 },
      scoreInfluence: zeroChannelCoefficients,
      geometryInfluence: zeroChannelCoefficients,
      termCoverageInfluence: zeroChannelCoefficients,
      pairwiseAgreementInfluence: zeroChannelCoefficients,
      denseConfidenceInfluence: zeroChannelCoefficients,
      identifierInfluence: zeroChannelCoefficients,
      queryLengthInfluence: { ...zeroChannelCoefficients, identity: -1, dense: 1 },
    }
    const shortWeights = routeWithEvidence(buildRoutingEvidence("target", rankings), config)
    const longWeights = routeWithEvidence(
      buildRoutingEvidence(
        "find the implementation that handles this target in this repository",
        rankings,
      ),
      config,
    )

    expect(shortWeights.identity).toBeGreaterThan(shortWeights.dense)
    expect(longWeights.dense).toBeGreaterThan(longWeights.identity)
  })

  it("recognizes concentrated score geometry as stronger evidence", () => {
    const rankings = {
      identity: [],
      camelcase: [],
      bm25: [
        { chunkIndex: 0, score: 10 },
        { chunkIndex: 1, score: 1 },
        { chunkIndex: 2, score: 1 },
      ],
      dense: [
        { chunkIndex: 0, score: 0.51 },
        { chunkIndex: 1, score: 0.5 },
        { chunkIndex: 2, score: 0.5 },
      ],
      sparse: [],
    }
    const evidence = buildRoutingEvidence("find the target", rankings)
    const weights = routeWithEvidence(evidence, {
      baseWeights: { identity: 0, camelcase: 0, bm25: 1, dense: 1, sparse: 0 },
      scoreInfluence: zeroChannelCoefficients,
      geometryInfluence: { ...zeroChannelCoefficients, bm25: 1, dense: 1 },
      termCoverageInfluence: zeroChannelCoefficients,
      pairwiseAgreementInfluence: zeroChannelCoefficients,
      denseConfidenceInfluence: zeroChannelCoefficients,
      identifierInfluence: zeroChannelCoefficients,
      queryLengthInfluence: zeroChannelCoefficients,
    })

    expect(evidence.channels.bm25.scoreGeometry.confidence).toBeGreaterThan(
      evidence.channels.dense.scoreGeometry.confidence,
    )
    expect(weights.bm25).toBeGreaterThan(weights.dense)
  })

  it("measures lexical and identifier query-term coverage", () => {
    const complete = buildQueryTermCoverage(
      "loadProjectConfiguration",
      corpus.bm25Index,
      corpus.identifierIndex,
    )
    const partial = buildQueryTermCoverage("load missing", corpus.bm25Index, corpus.identifierIndex)

    expect(complete.bm25Idf).toBe(1)
    expect(complete.identity).toBe(1)
    expect(complete.camelcase).toBe(1)
    expect(partial.bm25Idf).toBeLessThan(1)
    expect(partial.identity).toBe(0)
    expect(partial.camelcase).toBeLessThan(1)
  })

  it("uses symmetric pairwise agreement instead of one best peer", () => {
    const rankings = {
      identity: [
        { chunkIndex: 0, score: 1 },
        { chunkIndex: 1, score: 0.9 },
      ],
      camelcase: [
        { chunkIndex: 0, score: 2 },
        { chunkIndex: 2, score: 1 },
      ],
      bm25: [
        { chunkIndex: 3, score: 2 },
        { chunkIndex: 4, score: 1 },
      ],
      dense: [
        { chunkIndex: 0, score: 0.9 },
        { chunkIndex: 5, score: 0.8 },
      ],
      sparse: [],
    }
    const evidence = buildRoutingEvidence("find target", rankings)
    const weights = routeWithEvidence(evidence, {
      baseWeights: { identity: 1, camelcase: 0, bm25: 1, dense: 0, sparse: 0 },
      scoreInfluence: zeroChannelCoefficients,
      geometryInfluence: zeroChannelCoefficients,
      termCoverageInfluence: zeroChannelCoefficients,
      pairwiseAgreementInfluence: { ...zeroChannelCoefficients, identity: 1, bm25: 1 },
      denseConfidenceInfluence: zeroChannelCoefficients,
      identifierInfluence: zeroChannelCoefficients,
      queryLengthInfluence: zeroChannelCoefficients,
    })

    expect(evidence.pairwiseAgreement.identityCamelcase).toBeGreaterThan(
      evidence.pairwiseAgreement.identityBm25,
    )
    expect(weights.identity).toBeGreaterThan(weights.bm25)
  })

  it("recognizes a dense score outlier relative to its distribution", () => {
    const rankings = (dense: readonly { chunkIndex: number; score: number }[]) => ({
      identity: [],
      camelcase: [],
      bm25: [],
      dense,
      sparse: [],
    })
    const config = {
      baseWeights: { identity: 0, camelcase: 0, bm25: 0, dense: 1, sparse: 0 },
      scoreInfluence: zeroChannelCoefficients,
      geometryInfluence: zeroChannelCoefficients,
      termCoverageInfluence: zeroChannelCoefficients,
      pairwiseAgreementInfluence: zeroChannelCoefficients,
      denseConfidenceInfluence: { ...zeroChannelCoefficients, dense: 1 },
      identifierInfluence: zeroChannelCoefficients,
      queryLengthInfluence: zeroChannelCoefficients,
    }
    const strongEvidence = buildRoutingEvidence(
      "find target",
      rankings([
        { chunkIndex: 0, score: 0.99 },
        { chunkIndex: 1, score: 0.1 },
        { chunkIndex: 2, score: 0.1 },
      ]),
    )
    const flatEvidence = buildRoutingEvidence(
      "find target",
      rankings([
        { chunkIndex: 0, score: 0.51 },
        { chunkIndex: 1, score: 0.5 },
        { chunkIndex: 2, score: 0.5 },
      ]),
    )

    expect(strongEvidence.denseConfidence.confidence).toBeGreaterThan(
      flatEvidence.denseConfidence.confidence,
    )
    expect(routeWithEvidence(strongEvidence, config).dense).toBeGreaterThan(
      routeWithEvidence(flatEvidence, config).dense,
    )
  })

  it("measures full RRF against exact file-qualified gold targets", () => {
    const query = "project configuration"
    const ranked = fuseVariant("rrf", query, {
      ...rankLexicalChannels(query, corpus),
      dense: [{ chunkIndex: 0, score: 1 }],
      sparse: [],
    })
    const targets = resolveGoldTargets(
      [{ file: "src/chunk-0.ts", symbol: "loadProjectConfiguration" }],
      chunks,
      corpus.identifiersByChunk,
    )
    expect(targets[0]).toEqual(new Set([0]))
    expect(recallAt(ranked, targets, 1)).toBe(1)
  })

  it("measures binary NDCG without inflating duplicate or overlapping gold chunks", () => {
    const ranked = [
      { chunkIndex: 2, score: 4 },
      { chunkIndex: 0, score: 3 },
      { chunkIndex: 0, score: 2 },
      { chunkIndex: 1, score: 1 },
    ]
    const targets = [new Set([0]), new Set([0, 1])]

    expect(normalizedDiscountedCumulativeGain(ranked, targets, 4)).toBeCloseTo(
      (1 / Math.log2(3) + 1 / Math.log2(5)) / (1 + 1 / Math.log2(3)),
    )
    expect(normalizedDiscountedCumulativeGain(ranked, [], 5)).toBe(0)
    expect(normalizedDiscountedCumulativeGain(ranked, [new Set()], 5)).toBe(0)
  })

  it("resolves a quote to the chunk that contains it in the named file", () => {
    const gold = [{ file: "src/chunk-2.ts", text: "retries failed payment" }]

    expect(resolveGoldTargets(gold, chunks, corpus.identifiersByChunk)).toEqual([new Set([2])])
    expect(
      resolveGoldTargets(
        [{ ...gold[0], file: "src/chunk-3.ts" }],
        chunks,
        corpus.identifiersByChunk,
      ),
    ).toEqual([new Set()])
  })

  it("searches the words of a question as text and ranks by distinct matches", () => {
    expect(grepTerms("Wo prüft Version 3.0.2 die Größe der Version?")).toEqual([
      "prüft",
      "version",
      "3.0.2",
      "größe",
    ])

    const texts = [
      "payment\npayment\npayment",
      "nothing relevant",
      "Failed PAYMENT",
      "payment",
      "failed\npayment",
    ]
    const ranked = rankGrep(
      "Which failed payment is retried?",
      texts.map((text, idx) => ({ ...chunks[0], idx, text })),
    )
    // Both terms beat many lines with one term; more matching lines break the tie.
    expect(ranked.map(({ chunkIndex }) => chunkIndex)).toEqual([4, 2, 0, 3])
  })

  it("counts distinct files in the grouped list and distinct gold files", () => {
    const fileChunks = ["src/a.ts", "src/a.ts", "src/a.ts", "src/b.ts", "src/c.ts"].map(
      (file, idx) => ({ ...chunks[0], idx, file }),
    )
    const ranked = fileChunks.map(({ idx }) => ({ chunkIndex: idx, score: 1 - idx / 10 }))
    const gold = [
      { file: "src/a.ts", symbol: "first" },
      { file: "src/a.ts", symbol: "second" },
      { file: "src/b.ts", symbol: "third" },
    ]
    const needed = neededFiles({ groundTruth: gold })

    expect(groupedFiles(ranked, fileChunks, 2)).toEqual(["src/a.ts", "src/b.ts"])
    expect(fileRecallAt(groupedFiles(ranked, fileChunks, 20), needed, 1)).toBe(0.5)
    expect(fileRecallAt(groupedFiles(ranked, fileChunks, 20), needed, 2)).toBe(1)
    // Of the places in one part, any one is enough.
    const either = neededFiles({ groundTruth: gold, parts: [[gold[0]!, gold[2]!]] })
    expect(fileRecallAt(groupedFiles(ranked, fileChunks, 20), either, 1)).toBe(1)
    // The chunk list still needs four results to reach the second file.
    expect(recallAt(ranked, [new Set([3])], 3)).toBe(0)
  })

  it("fuses the production variant with the weights of a product query", () => {
    const query = "find target"
    const coverage = buildQueryTermCoverage(query, corpus.bm25Index, corpus.identifierIndex)
    const rankings = {
      identity: [],
      camelcase: [],
      bm25: [
        { chunkIndex: 2, score: 2 },
        { chunkIndex: 3, score: 1 },
      ],
      dense: [
        { chunkIndex: 3, score: 2 },
        { chunkIndex: 2, score: 1 },
      ],
      sparse: [],
    }

    // The base weight of Dense is four times that of BM25, and the index knows no word of the query.
    expect(
      fuseProduction(
        query,
        rankings,
        { importNames: [], fileStart: [] },
        coverage,
        corpus.chunks,
      )[0]?.chunkIndex,
    ).toBe(3)
    // The base weights would keep the Dense result first here as well.
    expect(
      fuseProduction(
        query,
        rankings,
        { importNames: [], fileStart: [] },
        { bm25Idf: 1, camelcase: 0, identity: 0 },
        corpus.chunks,
      )[0]?.chunkIndex,
    ).toBe(2)
  })

  it("keeps equal-weight RRF separate from production routing", () => {
    const rankings = {
      identity: [
        { chunkIndex: 0, score: 1 },
        { chunkIndex: 1, score: 0.5 },
      ],
      camelcase: [],
      bm25: [
        { chunkIndex: 1, score: 1 },
        { chunkIndex: 0, score: 0.5 },
      ],
      dense: [],
      sparse: [],
    }
    const equal = fuseVariant("rrf-equal", "target", rankings)
    const production = fuseVariant("rrf", "target", rankings)

    expect(equal[0]?.score).toBe(equal[1]?.score)
    expect(production[0]?.score).toBeGreaterThan(production[1]?.score ?? 0)
  })

  it("keeps prepared fusion quality identical on the benchmark fixture", () => {
    const weights = { identity: 1, camelcase: 1, bm25: 1, dense: 1, sparse: 1 }
    const quality = (
      ranked: readonly { readonly chunkIndex: number; readonly score: number }[],
      sample: ReturnType<typeof makeEvidenceRouterSamples>[number],
    ) => ({
      recallAt5: recallAt(ranked, sample.targets, 5),
      recallAt10: recallAt(ranked, sample.targets, 10),
      recallAt20: recallAt(ranked, sample.targets, 20),
      recallAt50: recallAt(ranked, sample.targets, 50),
      ndcgAt5: normalizedDiscountedCumulativeGain(ranked, sample.targets, 5),
      ndcgAt10: normalizedDiscountedCumulativeGain(ranked, sample.targets, 10),
      ndcgAt20: normalizedDiscountedCumulativeGain(ranked, sample.targets, 20),
      ndcgAt50: normalizedDiscountedCumulativeGain(ranked, sample.targets, 50),
      contextRecallAt4096: contextRecallAtBudget(ranked, sample.targets, sample.chunks, 4_096),
      meanReciprocalRank: reciprocalRank(ranked, sample.targets),
    })

    for (const method of ["rrf", "relative-score", "dbsf"] as const) {
      for (const sample of makeEvidenceRouterSamples()) {
        const direct = fuseRankings(method, sample.rankings, weights, 200)
        const prepared = prepareFusion(method, sample.rankings, 200).evaluate(weights)

        expect(prepared).toEqual(direct)
        expect(quality(prepared, sample)).toEqual(quality(direct, sample))
      }
    }
  })

  it("keeps prepared fusion identical for duplicate and truncated rankings", () => {
    const rankings = {
      identity: [
        { chunkIndex: 0, score: 1 },
        { chunkIndex: 0, score: 0.8 },
        { chunkIndex: 1, score: 0.4 },
      ],
      camelcase: [
        { chunkIndex: 1, score: 0.9 },
        { chunkIndex: 2, score: 0.2 },
      ],
      bm25: [
        { chunkIndex: 2, score: 9 },
        { chunkIndex: 2, score: 8 },
        { chunkIndex: 0, score: 1 },
      ],
      dense: [
        { chunkIndex: 3, score: 0.7 },
        { chunkIndex: 1, score: 0.6 },
      ],
      sparse: [
        { chunkIndex: 0, score: 4 },
        { chunkIndex: 3, score: 3 },
      ],
    }
    const weights = { identity: 0.5, camelcase: 0, bm25: 2, dense: 1.5, sparse: 0.25 }

    for (const method of ["rrf", "relative-score", "dbsf"] as const) {
      expect(prepareFusion(method, rankings, 2).evaluate(weights)).toEqual(
        fuseRankings(method, rankings, weights, 2),
      )
    }
  })

  it("fuses channel-relative scores without comparing raw score scales", () => {
    const ranked = fuseRankings(
      "relative-score",
      {
        identity: [],
        camelcase: [],
        bm25: [
          { chunkIndex: 0, score: 10 },
          { chunkIndex: 1, score: 9 },
          { chunkIndex: 2, score: 0 },
        ],
        dense: [
          { chunkIndex: 2, score: 0.6 },
          { chunkIndex: 1, score: 0.59 },
          { chunkIndex: 0, score: 0.58 },
        ],
        sparse: [],
      },
      { identity: 0, camelcase: 0, bm25: 1, dense: 1, sparse: 0 },
    )

    expect(ranked[0].chunkIndex).toBe(1)
    expect(ranked[0].score).toBeCloseTo(1.4)
  })

  it("normalizes relative scores from unsorted channel input", () => {
    const ranked = fuseRankings(
      "relative-score",
      {
        identity: [],
        camelcase: [],
        bm25: [
          { chunkIndex: 0, score: 0 },
          { chunkIndex: 1, score: 10 },
        ],
        dense: [],
        sparse: [],
      },
      { identity: 0, camelcase: 0, bm25: 1, dense: 0, sparse: 0 },
    )

    expect(ranked).toEqual([
      { chunkIndex: 1, score: 1 },
      { chunkIndex: 0, score: 0 },
    ])
  })

  it("assigns neutral DBSF evidence to a constant channel", () => {
    const ranked = fuseRankings(
      "dbsf",
      {
        identity: [{ chunkIndex: 0, score: 1 }],
        camelcase: [],
        bm25: [],
        dense: [],
        sparse: [],
      },
      { identity: 1, camelcase: 0, bm25: 0, dense: 0, sparse: 0 },
    )

    expect(ranked).toEqual([{ chunkIndex: 0, score: 0.5 }])
  })

  it("compares NDCG-first direct selection with the matched Recall-first ablation", () => {
    const quality = (ndcgAt5: number, recallAt5: number): QualitySummary => ({
      ndcgAt5,
      ndcgAt10: ndcgAt5,
      ndcgAt20: ndcgAt5,
      ndcgAt50: ndcgAt5,
      recallAt5,
      recallAt10: recallAt5,
      recallAt20: 1,
      recallAt50: 1,
      contextRecallAt4096: 1,
      meanReciprocalRank: recallAt5,
    })
    const ndcgFirst = quality(0.9, 0.7)
    const recallFirst = quality(0.8, 0.8)
    const ndcgConfig = emptyRouterConfig({
      identity: 1,
      camelcase: 0,
      bm25: 1,
      dense: 1,
      sparse: 1,
    })
    const recallConfig = emptyRouterConfig({
      identity: 0.5,
      camelcase: 0,
      bm25: 1,
      dense: 1,
      sparse: 1,
    })

    expect(compareObjectiveQuality(ndcgFirst, recallFirst, "direct", recallFirst)).toBeLessThan(0)
    expect(compareObjectiveQuality(ndcgFirst, recallFirst, "direct-recall-first")).toBeGreaterThan(
      0,
    )
    expect(
      compareObjectiveQuality(ndcgFirst, recallFirst, "reranker-top20", recallFirst),
    ).toBeGreaterThan(0)
    expect(compareObjectiveQuality(quality(0.9, 0.8), quality(0.1, 0.8), "reranker-top20")).toBe(0)
    const selections = selectObjectiveArchiveCandidates(
      [
        { config: ndcgConfig, quality: ndcgFirst },
        { config: recallConfig, quality: recallFirst },
      ],
      () => true,
      recallFirst,
    )
    expect(selections.find(({ objective }) => objective === "direct")?.candidate?.config).toBe(
      ndcgConfig,
    )
    expect(
      selections.find(({ objective }) => objective === "direct-recall-first")?.candidate?.config,
    ).toBe(recallConfig)
    expect(
      selections.every(({ selectionStability }) => selectionStability.metric !== undefined),
    ).toBe(true)
  })

  it("selects one evidence router across queries with different reliable channels", async () => {
    const samples = makeEvidenceRouterSamples()

    const routerResults = await optimizeEvidenceRouter(
      "fixture",
      "dbsf",
      "grouped-5-fold",
      "1",
      samples,
      samples,
    )
    expect(routerResults.map((result) => result.objective)).toEqual([...ROUTER_OBJECTIVES])
    expect(routerResults.every((result) => result.productionDevelopment.recallAt50 >= 0)).toBe(true)
    const result = selectTop20Router(routerResults)
    expect(result.fusion).toBe("dbsf")
    expect(result.config.fusion).toBe("dbsf")
    expect(result.searchDiagnostics.parameterCount).toBe(40)
    expect(Object.keys(result.searchDiagnostics.parameterLevels)).toHaveLength(40)
    expect(result.searchDiagnostics.proxyFullAgreement).toBeGreaterThanOrEqual(0)
    expect(result.searchDiagnostics.proxyFullAgreement).toBeLessThanOrEqual(1)
    expect(
      result.holdoutBreakdown.map(({ dimension, name }) => `${dimension}:${name}`).sort(),
    ).toEqual([
      "aggregate:all",
      "query-form:naturalQuestion",
      "query-form:searchPhrase",
      "repository:fixture",
    ])
    expect(
      result.holdoutBreakdown.every(
        ({ candidate, baseline }) => candidate.recallAt20 >= 0 && baseline.recallAt20 >= 0,
      ),
    ).toBe(true)
    expect(Object.values(result.config.baseWeights).every((weight) => weight > 0)).toBe(true)
    const influenceNames = [
      "scoreInfluence",
      "geometryInfluence",
      "termCoverageInfluence",
      "pairwiseAgreementInfluence",
      "denseConfidenceInfluence",
      "identifierInfluence",
      "queryLengthInfluence",
    ] as const
    const totalInfluence = influenceNames.reduce(
      (sum, name) =>
        sum +
        Object.values(result.config[name]).reduce(
          (coefficientSum, value) => coefficientSum + Math.abs(value),
          0,
        ),
      0,
    )
    expect(totalInfluence).toBeGreaterThan(0)
    expect(result.validation.recallAt20).toBeGreaterThan(result.staticValidation.recallAt20)
  })

  it("keeps the parallel evidence-router search equal to the serial search", async () => {
    const samples = makeEvidenceRouterSamples()
    const serial = selectTop20Router(
      await optimizeEvidenceRouter("fixture", "dbsf", "grouped-5-fold", "1", samples, samples),
    )
    const parallel = selectTop20Router(
      await optimizeEvidenceRouter(
        "fixture",
        "dbsf",
        "grouped-5-fold",
        "1",
        samples,
        samples,
        undefined,
        { workerCount: 2, batchSize: 8, fallbackToSerial: false },
      ),
    )

    expect(withoutSearchTimings(parallel)).toEqual(withoutSearchTimings(serial))
  })

  it("funnels broad proxy waves into a small full-quality finalist set", async () => {
    const samples = makeEvidenceRouterSamples()
    const result = selectTop20Router(
      await optimizeEvidenceRouter(
        "fixture",
        "dbsf",
        "grouped-5-fold",
        "1",
        samples,
        samples,
        undefined,
        {
          workerCount: 0,
          globalScouts: 16,
          seedHypotheses: true,
          localCloudPoints: 2,
          localCloudRadiusLevels: 1,
        },
      ),
    )

    expect(result.searchDiagnostics.proxyEvaluations).toBeGreaterThan(
      result.searchDiagnostics.fullEvaluations,
    )
    expect(result.searchDiagnostics.fullEvaluations).toBeLessThan(384)
    expect(result.searchDiagnostics.localCloudCandidates).toBeGreaterThan(0)
  })

  it("does not treat a guardrail-failing fallback as promotable", () => {
    const selection = selectEligibleCandidate([{ name: "fallback" }], () => false)

    expect(selection).toEqual({
      candidate: undefined,
      promotionStatus: "no-eligible-candidate",
    })
  })

  it("keeps router fitting deterministic and independent of validation samples", async () => {
    const development = makeEvidenceRouterSamples()
    const first = selectTop20Router(
      await optimizeEvidenceRouter(
        "fixture",
        "dbsf",
        "grouped-5-fold",
        "1",
        development,
        development,
      ),
    )
    const repeat = selectTop20Router(
      await optimizeEvidenceRouter(
        "fixture",
        "dbsf",
        "grouped-5-fold",
        "1",
        development,
        development,
      ),
    )
    const alteredValidation = development.map((sample) => ({
      ...sample,
      targets: [new Set([0])],
    }))
    const withAlteredValidation = selectTop20Router(
      await optimizeEvidenceRouter(
        "fixture",
        "dbsf",
        "grouped-5-fold",
        "1",
        development,
        alteredValidation,
      ),
    )

    expect(repeat.config).toEqual(first.config)
    expect(repeat.development).toEqual(first.development)
    expect(first.development.recallAt20).toBeGreaterThanOrEqual(first.staticDevelopment.recallAt20)
    expect(withAlteredValidation.config).toEqual(first.config)
    expect(withAlteredValidation.development).toEqual(first.development)
    expect(withAlteredValidation.staticDevelopment).toEqual(first.staticDevelopment)
  })
})
