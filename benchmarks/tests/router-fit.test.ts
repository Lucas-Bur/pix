import { describe, expect, it } from "@effect/vitest"

import type { ChannelRankings } from "../../src/domain/retrieval.js"
import { SIGNAL_COEFFICIENTS } from "../../src/domain/retrieval.js"
import { fuseProduction } from "../retrieval/evaluation/ranking.js"
import { fitRouter, leaveOneOut, meanGain } from "../retrieval/router-fit/fit.js"
import { minimize } from "../retrieval/router-fit/minimize.js"
import { addLoss, measure, rankChunks } from "../retrieval/router-fit/objective.js"
import {
  PARAMETER_COUNT,
  toCoefficients,
  toFitQuery,
  toParameters,
  type FitQuery,
} from "../retrieval/router-fit/queries.js"

const CHUNKS = 24

const chunks = Array.from({ length: CHUNKS }, (_, idx) => ({
  id: `chunk-${idx}`,
  idx,
  // Every third file is a test, so the path weights matter as well.
  file: `src/file-${Math.floor(idx / 2)}${Math.floor(idx / 2) % 3 === 2 ? ".test" : ""}.ts`,
  startLine: 1,
  endLine: 2,
  startOffset: 0,
  endOffset: 4,
  text: "text",
}))

/** Rankings that look random but are the same in every run. */
const list = (seed: number, length: number) =>
  Array.from({ length }, (_, index) => ({
    chunkIndex: (index * 7 + seed * 5) % CHUNKS,
    score: 1 / (index + 1 + (seed % 3)) + 0.01 * seed,
  }))

const QUERY = "where is the target"
const TERM_COVERAGE = { bm25Idf: 0.8, identity: 0.2, camelcase: 0.4 }

const sampleOf = (seed: number, repository: string, first: number) => {
  const rankings: ChannelRankings = {
    identity: seed % 2 ? list(seed, 4) : [],
    camelcase: list(seed + 1, 8),
    // BM25 is right in every query.
    bm25: list(0, 12).map(({ score }, index) => ({ chunkIndex: (first + index) % CHUNKS, score })),
    dense: list(seed + 3, 20),
    sparse: list(seed + 4, 16),
  }
  return {
    repository,
    intentId: `question-${seed}`,
    queryKind: "naturalQuestion" as const,
    groupedFold: 0,
    query: QUERY,
    rankings,
    targets: [new Set([first])],
    chunks,
    termCoverage: TERM_COVERAGE,
    coverage: list(seed + 2, 9),
    fileRankings: {
      importNames: [{ file: "src/file-1.ts", score: 2 }],
      fileStart: list(seed + 5, 9).map(({ chunkIndex, score }) => ({
        file: `src/file-${chunkIndex}.ts`,
        score,
      })),
    },
  }
}

const queryOf = (seed: number, repository = "a"): FitQuery => {
  const first = (seed * 11) % CHUNKS
  return toFitQuery(sampleOf(seed, repository, first), [new Set([chunks[first]!.file])])
}

describe("router fit", () => {
  it("ranks the chunks like a product query with the shipped coefficients", () => {
    for (const seed of [1, 2, 3, 4]) {
      const sample = sampleOf(seed, "a", seed)
      const query = toFitQuery(sample, [new Set(["src/file-1.ts"])])
      const product = fuseProduction(
        QUERY,
        sample.rankings,
        sample.coverage,
        sample.fileRankings,
        TERM_COVERAGE,
        chunks,
      )
      expect(
        rankChunks(toParameters(SIGNAL_COEFFICIENTS), query).map((at) => query.chunkIndexes[at]),
      ).toEqual(product.map(({ chunkIndex }) => chunkIndex))
    }
    expect(toCoefficients(toParameters(SIGNAL_COEFFICIENTS))).toEqual(SIGNAL_COEFFICIENTS)
  })

  it("has the gradient of its loss", () => {
    const query = queryOf(3)
    const point = Float64Array.from({ length: PARAMETER_COUNT }, (_, index) => Math.sin(index) / 5)
    const gradient = new Float64Array(PARAMETER_COUNT)
    addLoss(point, query, 1, gradient)
    const lossAt = (index: number, offset: number) =>
      addLoss(
        point.map((value, at) => (at === index ? value + offset : value)),
        query,
        1,
        new Float64Array(PARAMETER_COUNT),
      )
    expect(gradient.some((value) => Math.abs(value) > 1e-3)).toBe(true)
    for (const [index, value] of gradient.entries())
      expect(value).toBeCloseTo((lossAt(index, 1e-5) - lossAt(index, -1e-5)) / 2e-5, 6)
  })

  it("counts a part as found when any of its files is listed, and needs every part", () => {
    const sample = sampleOf(2, "a", 6)
    const at = (needed: readonly ReadonlySet<string>[]) =>
      measure(new Float64Array(PARAMETER_COUNT), toFitQuery(sample, needed))
    const files = new Set(chunks.map(({ file }) => file))

    expect(at([files])).toMatchObject({ files5: 100, all5: 100, first: 100 })
    expect(at([files, new Set(["src/missing.ts"])])).toMatchObject({
      files5: 50,
      all5: 0,
      first: 100,
    })
  })

  it("finds the minimum of a badly scaled valley", () => {
    // Rosenbrock's function, with its minimum at (1, 1).
    const point = minimize(
      ([x = 0, y = 0], gradient) => {
        gradient[0] = -2 * (1 - x) - 400 * x * (y - x ** 2)
        gradient[1] = 200 * (y - x ** 2)
        return (1 - x) ** 2 + 100 * (y - x ** 2) ** 2
      },
      Float64Array.of(-1.2, 1),
      200,
    )
    expect(point[0]).toBeCloseTo(1, 3)
    expect(point[1]).toBeCloseTo(1, 3)
  })

  it("shortens a step that leaves the range of numbers", () => {
    // The first full step overflows, and Infinity / Infinity is NaN.
    const [x] = minimize(([x = 0], gradient) => {
      const wall = Math.exp(1000 * x)
      gradient[0] = -1 + wall / (1 + wall)
      return -x + (Math.log(1 + wall) * ((1 + wall) / (1 + wall))) / 1000
    }, Float64Array.of(-1))
    expect(x).toBeGreaterThan(-0.01)
    expect(x).toBeLessThan(0.8)
  })

  it("learns which channel to trust and helps a repository that it has not seen", () => {
    const queries = ["a", "b", "c"].flatMap((repository, offset) =>
      Array.from({ length: 6 }, (_, index) => queryOf(offset * 6 + index, repository)),
    )
    const fitted = fitRouter(queries, 4)

    expect(meanGain(queries, fitted).objective).toBeGreaterThan(5)
    expect(fitRouter(queries, 4)).toEqual(fitted)
    const heldOut = leaveOneOut(queries, 4)
    expect(heldOut.map(({ repository, queries: count }) => [repository, count])).toEqual([
      ["a", 6],
      ["b", 6],
      ["c", 6],
    ])
    for (const { gain } of heldOut) expect(gain.objective).toBeGreaterThan(5)
  })
})
