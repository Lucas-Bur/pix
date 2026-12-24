import { expect, it } from "vitest"

import { PRODUCTION_ROUTER_CONFIG, type ChannelRankings } from "../../domain/retrieval.js"
import { buildRoutingEvidence, type WeightFactors } from "./evidence-router.js"
import { routeAndFuse } from "./route-and-fuse.js"

const factors: WeightFactors = {
  identity: 1,
  camelcase: 1,
  bm25: 1,
  dense: 1,
  sparse: 1,
  importNames: 1,
  fileStart: 1,
}

it("weight factors decide between channels and file signals that disagree", () => {
  const ranked = (...chunks: readonly number[]) =>
    chunks.map((chunkIndex, index) => ({ chunkIndex, score: 3 - index }))
  const rankings: ChannelRankings = {
    identity: [],
    camelcase: [],
    bm25: ranked(0, 1, 2),
    dense: ranked(1, 0, 2),
    sparse: [],
  }
  const best = (weights?: WeightFactors) =>
    routeAndFuse(
      rankings,
      buildRoutingEvidence("find the target", rankings),
      PRODUCTION_ROUTER_CONFIG,
      {
        rankings: {
          importNames: [
            { file: "2", score: 9 },
            { file: "0", score: 1 },
          ],
          fileStart: [],
        },
        fileOf: String,
      },
      weights,
    )[0]?.chunkIndex

  expect(best()).toBe(1)
  expect(best({ ...factors, bm25: 10 })).toBe(0)
  expect(best({ ...factors, importNames: 20 })).toBe(2)
})
