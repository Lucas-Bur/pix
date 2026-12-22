import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { QUESTION_TYPES } from "../retrieval/corpus/manifest.js"
import { runQuestionTypeBenchmark } from "../retrieval/question-types.js"

it.effect("measures every question type with pix and grep", () =>
  Effect.gen(function* () {
    const { artifact, outputPath } = yield* runQuestionTypeBenchmark()

    for (const variant of ["production", "grep"]) {
      const rows = artifact.measurements.filter((row) => row.variant === variant)
      expect(new Set(rows.map(({ category }) => category))).toEqual(new Set(QUESTION_TYPES))
      // A file is listed no later than the chunk with the answer.
      expect(rows.every((row) => row.fileRecallAt5 >= row.recallAt5)).toBe(true)
    }
    expect(outputPath).toMatch(/benchmarks[\\/]results[\\/]question-types-.*\.json$/)
  }),
)
