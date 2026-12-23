import { expect, it } from "vitest"

import { PRODUCTION_ROUTER_CONFIG, decodeEvidenceRouterConfig } from "./retrieval.js"

it("rejects malformed production configurations", () => {
  expect(() =>
    decodeEvidenceRouterConfig({ ...PRODUCTION_ROUTER_CONFIG, fusion: "unknown" }),
  ).toThrow()
})

it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
  "rejects non-finite router values: %s",
  (value) => {
    expect(() =>
      decodeEvidenceRouterConfig({
        ...PRODUCTION_ROUTER_CONFIG,
        baseWeights: { ...PRODUCTION_ROUTER_CONFIG.baseWeights, dense: value },
      }),
    ).toThrow()
  },
)
