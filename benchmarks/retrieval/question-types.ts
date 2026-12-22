import { Effect } from "effect"

import { DEFAULT_CONFIG } from "../../src/domain/config.js"
import { loadQuestionTypeManifests } from "./corpus/repository.js"
import { collectBenchmarkData } from "./evaluation/collect.js"
import { assignGroupedFolds } from "./evaluation/folds.js"
import {
  renderQuestionTypeReport,
  type QuestionTypeArtifact,
} from "./evaluation/question-type-report.js"
import { writeResult } from "./results.js"
import { selectModels } from "./runner.js"

/** Measure the question types with one model. Nothing is fitted, so no router search runs. */
export const runQuestionTypeBenchmark = (): Effect.Effect<
  { readonly artifact: QuestionTypeArtifact; readonly outputPath: string },
  Error
> =>
  Effect.gen(function* () {
    const startedAt = performance.now()
    const manifests = yield* loadQuestionTypeManifests()
    const models = yield* selectModels()
    const { chunkTokens, repositories, measurements } = yield* collectBenchmarkData(
      manifests,
      models,
      assignGroupedFolds(manifests, 1),
    )
    const artifact: QuestionTypeArtifact = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      totalDurationMs: performance.now() - startedAt,
      models,
      chunkConfig: { chunkTokens, overlapLines: DEFAULT_CONFIG.overlapLines },
      repositories,
      measurements,
    }
    const outputPath = yield* writeResult(
      "question-types",
      artifact,
      renderQuestionTypeReport(artifact),
    )
    return { artifact, outputPath }
  })
