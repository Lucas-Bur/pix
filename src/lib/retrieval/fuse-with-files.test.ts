import { expect, it } from "vitest"

import {
  BASE_WEIGHTS,
  PRODUCTION_ROUTER_CONFIG,
  type ChannelRankings,
  type RankingWeights,
} from "../../domain/retrieval.js"
import { fuseWithFiles } from "./fuse-with-files.js"

it("weights decide between channels and file signals that disagree", () => {
  const ranked = (...chunks: readonly number[]) =>
    chunks.map((chunkIndex, index) => ({ chunkIndex, score: 3 - index }))
  const rankings: ChannelRankings = {
    identity: [],
    camelcase: [],
    bm25: ranked(0, 1, 2),
    dense: ranked(1, 0, 2),
    sparse: [],
  }
  const best = (weights: RankingWeights) =>
    fuseWithFiles(rankings, weights, PRODUCTION_ROUTER_CONFIG, {
      rankings: {
        importNames: [
          { file: "2", score: 9 },
          { file: "0", score: 1 },
        ],
        fileStart: [],
      },
      fileOf: String,
    })[0]?.chunkIndex

  expect(best(BASE_WEIGHTS)).toBe(1)
  expect(best({ ...BASE_WEIGHTS, bm25: 2.5 })).toBe(0)
  expect(best({ ...BASE_WEIGHTS, importNames: 4 })).toBe(2)
})
