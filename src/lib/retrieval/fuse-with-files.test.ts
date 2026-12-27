import { expect, it } from "vitest"

import {
  BASE_WEIGHTS,
  PRODUCTION_ROUTER_CONFIG,
  type ChannelRankings,
  type RankingWeights,
} from "../../domain/retrieval.js"
import { fuseWithFiles } from "./fuse-with-files.js"

it("weights decide between channels and other rankings that disagree", () => {
  const inOrder = (...chunks: readonly number[]) =>
    chunks.map((chunkIndex, index) => ({ chunkIndex, score: 3 - index }))
  const rankings: ChannelRankings = {
    identity: [],
    camelcase: [],
    bm25: inOrder(0, 1, 2),
    dense: inOrder(1, 0, 2),
    sparse: [],
  }
  const ranked = (weights: RankingWeights) =>
    fuseWithFiles(rankings, weights, PRODUCTION_ROUTER_CONFIG, {
      coverage: [
        { chunkIndex: 2, score: 1 },
        { chunkIndex: 1, score: 0.1 },
        { chunkIndex: 7, score: 0.1 },
      ],
      rankings: {
        importNames: [
          { file: "2", score: 9 },
          { file: "0", score: 1 },
        ],
        fileStart: [],
      },
      fileOf: String,
    }).map(({ chunkIndex }) => chunkIndex)

  // The other rankings add no chunk, so 7 never appears.
  expect(ranked(BASE_WEIGHTS)).toEqual([1, 0, 2])
  expect(ranked({ ...BASE_WEIGHTS, bm25: 2.5 })[0]).toBe(0)
  expect(ranked({ ...BASE_WEIGHTS, importNames: 4 })[0]).toBe(2)
  expect(ranked({ ...BASE_WEIGHTS, coverage: 4 })[0]).toBe(2)
})
