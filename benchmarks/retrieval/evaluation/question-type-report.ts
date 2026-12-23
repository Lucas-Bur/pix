import { QUESTION_TYPES } from "../corpus/manifest.js"
import { average, percent, renderTable } from "./report.js"
import type { BenchmarkArtifact, QueryMeasurement, RetrievalVariant } from "./types.js"

/** Machine-readable output of one run over the question types. */
export interface QuestionTypeArtifact extends Pick<
  BenchmarkArtifact,
  "generatedAt" | "models" | "chunkConfig" | "repositories" | "measurements"
> {
  readonly schemaVersion: 1
  readonly totalDurationMs: number
}

/** The product fusion, the text search baseline, and the channels that explain the difference. */
const REPORTED_VARIANTS: readonly RetrievalVariant[] = [
  "production",
  "grep",
  "bm25",
  "dense",
  "sparse",
]

const goldRanks = (row: QueryMeasurement | undefined): string =>
  row?.goldRanks.map((rank) => rank ?? "-").join(", ") ?? "-"

/** Render quality by question type and the rank of the answer for each question. */
export const renderQuestionTypeReport = (artifact: QuestionTypeArtifact): string => {
  const { measurements } = artifact
  const groups = [
    ...QUESTION_TYPES.map((type) => ({
      name: type,
      rows: measurements.filter(({ category }) => category === type),
    })),
    { name: "all", rows: measurements },
  ]
  const quality = groups.flatMap(({ name, rows }) =>
    REPORTED_VARIANTS.flatMap((variant) => {
      const selected = rows.filter((row) => row.variant === variant)
      if (selected.length === 0) return []
      return [
        [
          name,
          String(selected.length),
          variant,
          percent(average(selected, (row) => row.recallAt5)),
          percent(average(selected, (row) => row.recallAt10)),
          percent(average(selected, (row) => row.recallAt20)),
          percent(average(selected, (row) => row.ndcgAt10)),
          average(selected, (row) => row.reciprocalRank).toFixed(3),
          percent(average(selected, (row) => row.fileRecallAt1)),
          percent(average(selected, (row) => row.fileRecallAt5)),
          percent(average(selected, (row) => row.fileRecallAt10)),
          percent(average(selected, (row) => row.fileRecallAt20)),
        ],
      ]
    }),
  )
  const questions = measurements
    .filter(({ variant }) => variant === "production")
    .map((row) => [
      row.questionId,
      row.query,
      ...REPORTED_VARIANTS.map((variant) =>
        goldRanks(
          measurements.find(
            (other) =>
              other.repository === row.repository &&
              other.questionId === row.questionId &&
              other.variant === variant,
          ),
        ),
      ),
    ])
  return `${[
    "# Retrieval Quality by Question Type",
    "",
    `Generated: ${artifact.generatedAt}. Model: ${artifact.models.join(", ")}. Duration: ${(artifact.totalDurationMs / 1_000).toFixed(1)} s.`,
    "",
    ...renderTable(
      [
        "Question type",
        "Questions",
        "Variant",
        "R@5",
        "R@10",
        "R@20",
        "NDCG@10",
        "MRR",
        "File R@1",
        "File R@5",
        "File R@10",
        "File R@20",
      ],
      ["---", "---:", "---", ...Array.from({ length: 9 }, () => "---:")],
      quality,
    ),
    "",
    "## Rank of the Answer",
    "",
    "Position of the first chunk that contains the answer. `-` means the variant did not return it.",
    "",
    ...renderTable(
      ["Question", "Query", ...REPORTED_VARIANTS],
      ["---", "---", ...REPORTED_VARIANTS.map(() => "---:")],
      questions,
    ),
  ].join("\n")}\n`
}
