import { Effect } from "effect"

import { SIGNAL_COEFFICIENTS, type SignalCoefficients } from "../../../src/domain/retrieval.js"
import type { BenchmarkManifest } from "../corpus/manifest.js"
import {
  loadCorpusManifests,
  loadNeededFilesManifests,
  loadQuestionTypeManifests,
} from "../corpus/repository.js"
import { collectBenchmarkData } from "../evaluation/collect.js"
import { assignGroupedFolds } from "../evaluation/folds.js"
import { neededFiles } from "../evaluation/metrics.js"
import { writeResult } from "../results.js"
import { selectModels, selectValues } from "../runner.js"
import { fitRouter, leaveOneOut, meanGain, type HeldOutGain } from "./fit.js"
import type { FitQuality } from "./objective.js"
import { toCoefficients, toFitQuery, toParameters, type FitQuery } from "./queries.js"

/** Fits per left-out repository, and for the final values. */
const HOLDOUT_FITS = 12
const FINAL_FITS = 40

interface RouterFitArtifact {
  readonly schemaVersion: 1
  readonly generatedAt: string
  readonly model: string
  readonly queries: number
  /** Points against the base weights on repositories that were left out of the fit. */
  readonly heldOut: readonly HeldOutGain[]
  /** Points of the shipped coefficients. Most of these repositories were in their fit. */
  readonly shipped: readonly HeldOutGain[]
  /** Values for `SIGNAL_COEFFICIENTS`, fitted to all selected repositories. */
  readonly coefficients: SignalCoefficients
}

/** Collect the rankings of one manifest and keep only the numbers of the fit. */
const collectFitQueries = (
  manifest: BenchmarkManifest,
  model: string,
): Effect.Effect<readonly FitQuery[], Error> =>
  Effect.map(
    collectBenchmarkData([manifest], [model], assignGroupedFolds([manifest], 1)),
    ({ samplesByModel }) => {
      const needed = new Map(
        manifest.questions.map((question) => [
          question.id,
          // The older manifests do not say whether a question needs all of its files.
          question.parts
            ? neededFiles(question)
            : [new Set(question.groundTruth.map(({ file }) => file))],
        ]),
      )
      return (samplesByModel.get(model) ?? []).map((sample) =>
        toFitQuery(sample, needed.get(sample.intentId)!),
      )
    },
  )

const COLUMNS: readonly (readonly [keyof FitQuality, string])[] = [
  ["objective", "Objective"],
  ["files5", "Files in first 5"],
  ["all5", "All in first 5"],
  ["files10", "Files in first 10"],
  ["ndcg20", "NDCG@20"],
  ["first", "First place"],
]

const renderGains = (title: string, rows: readonly HeldOutGain[]): string => {
  const mean = (name: keyof FitQuality) =>
    rows.reduce((sum, { gain }) => sum + gain[name], 0) / rows.length
  const line = (label: string, queries: number, value: (name: keyof FitQuality) => number) =>
    `| ${[label, queries, ...COLUMNS.map(([name]) => value(name).toFixed(1))].join(" | ")} |`
  return [
    `## ${title}`,
    "",
    `| Repository | Queries | ${COLUMNS.map(([, label]) => label).join(" | ")} |`,
    `| --- | ---: |${" ---: |".repeat(COLUMNS.length)}`,
    ...rows.map(({ repository, queries, gain }) => line(repository, queries, (name) => gain[name])),
    line(
      "mean of repositories",
      rows.reduce((sum, { queries }) => sum + queries, 0),
      mean,
    ),
    "",
  ].join("\n")
}

const renderReport = ({ model, queries, heldOut, shipped, coefficients }: RouterFitArtifact) =>
  [
    "# Router fit",
    "",
    `Model ${model}, ${queries} queries. All values are points against the base weights.`,
    "",
    renderGains("New fit, each repository left out of its own fit", heldOut),
    renderGains("Shipped coefficients", shipped),
    "## Coefficients of the new fit",
    "",
    "```json",
    JSON.stringify(coefficients, null, 2),
    "```",
    "",
  ].join("\n")

/** Fit the coefficients of the router to every question of the benchmark. Changes no source file. */
export const runRouterFit = (): Effect.Effect<
  { readonly artifact: RouterFitArtifact; readonly outputPath: string },
  Error
> =>
  Effect.gen(function* () {
    const selected = selectValues(process.env.PIX_BENCH_REPOS)
    const manifests = [
      ...(yield* loadCorpusManifests()),
      ...(yield* loadQuestionTypeManifests()),
      ...(yield* loadNeededFilesManifests()),
    ].filter(({ id }) => selected?.has(id) ?? true)
    const [model] = yield* selectModels()
    const queries = (yield* Effect.forEach(manifests, (manifest) =>
      collectFitQueries(manifest, model!),
    )).flat()
    const heldOut = leaveOneOut(queries, HOLDOUT_FITS)
    const shipped = toParameters(SIGNAL_COEFFICIENTS)
    const artifact: RouterFitArtifact = {
      schemaVersion: 1,
      generatedAt: new Date().toISOString(),
      model: model!,
      queries: queries.length,
      heldOut,
      shipped: heldOut.map(({ repository, queries: count }) => ({
        repository,
        queries: count,
        gain: meanGain(
          queries.filter((query) => query.repository === repository),
          shipped,
        ),
      })),
      coefficients: toCoefficients(fitRouter(queries, FINAL_FITS)),
    }
    const outputPath = yield* writeResult("router-fit", artifact, renderReport(artifact))
    return { artifact, outputPath }
  })
