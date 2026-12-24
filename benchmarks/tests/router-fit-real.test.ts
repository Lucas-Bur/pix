import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { runRouterFit } from "../retrieval/router-fit/run.js"

it.effect("fits the router to all benchmark questions", () =>
  Effect.gen(function* () {
    const { artifact, outputPath } = yield* runRouterFit()

    expect(artifact.heldOut.length).toBeGreaterThan(1)
    expect(artifact.queries).toBe(artifact.heldOut.reduce((sum, { queries }) => sum + queries, 0))
    expect(outputPath).toMatch(/benchmarks[\\/]results[\\/]router-fit-.*\.json$/)
  }),
)
