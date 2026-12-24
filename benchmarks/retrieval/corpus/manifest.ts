import { Schema } from "effect"

/** Benchmark repository size band used for report segmentation. */
const RepositorySizeSchema = Schema.Literals(["small", "medium", "large"])

/** Exact file-qualified symbol expected to be retrieved for one question. */
const GoldLocationSchema = Schema.Struct({
  file: Schema.String,
  symbol: Schema.String,
})

/** Exact quote expected to be retrieved, for documents and tests that declare no symbol. */
const GoldTextSchema = Schema.Struct({
  file: Schema.String,
  /** Part of one line that occurs exactly once in the indexed corpus. */
  text: Schema.NonEmptyString,
})

/** Four representations of the same repository-navigation intent. */
const QueryFormsSchema = Schema.Struct({
  identifier: Schema.String,
  searchPhrase: Schema.String,
  naturalQuestion: Schema.String,
  agentTask: Schema.String,
})

/** One authored retrieval question and its exact ground-truth locations. */
const BenchmarkQuestionSchema = Schema.Struct({
  id: Schema.String,
  queries: QueryFormsSchema,
  category: Schema.String,
  difficulty: Schema.Literals(["easy", "medium", "hard"]),
  groundTruth: Schema.NonEmptyArray(GoldLocationSchema),
})

/** Versioned manifest for one pinned real-world benchmark repository. */
export const CorpusManifestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(2),
  id: Schema.String,
  repository: Schema.String,
  revision: Schema.String,
  language: Schema.String,
  size: RepositorySizeSchema,
  includeRoots: Schema.Array(Schema.String),
  excludePaths: Schema.Array(Schema.String),
  extensions: Schema.Array(Schema.String),
  questions: Schema.Array(BenchmarkQuestionSchema),
})

/** Question types that are measured and reported, but never used to fit a router. */
export const QUESTION_TYPES = [
  "german-question-code",
  "german-question-docs",
  "near-duplicate-class",
  "document-version",
  "production-code",
  "test-code",
  "outdated-document",
] as const

/** Manifest of `benchmarks/corpus/question-types`: one query per question, grouped by type. */
export const QuestionTypeManifestSchema = Schema.Struct({
  ...CorpusManifestSchema.fields,
  questions: Schema.Array(
    Schema.Struct({
      ...BenchmarkQuestionSchema.fields,
      queries: Schema.Struct({ naturalQuestion: Schema.String }),
      category: Schema.Literals(QUESTION_TYPES),
      groundTruth: Schema.NonEmptyArray(Schema.Union([GoldLocationSchema, GoldTextSchema])),
    }),
  ),
})

/**
 * Manifest of `benchmarks/corpus/needed-files`: questions whose answer can need several files. The
 * router is fitted with them, see `benchmarks/retrieval/router-fit`.
 */
export const NeededFilesManifestSchema = Schema.Struct({
  ...CorpusManifestSchema.fields,
  questions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      /** `any`: several files answer it alone. `multi`: it needs several files. `other`: no code. */
      type: Schema.Literals(["single", "any", "multi", "other"]),
      /** The keywords and the name are guesses of an agent that saw neither code nor answers. */
      queries: Schema.Struct({
        naturalQuestion: Schema.String,
        searchPhrase: Schema.String,
        identifier: Schema.String,
      }),
      /** All parts are needed. Of the places within one part, any one is enough. */
      parts: Schema.NonEmptyArray(Schema.NonEmptyArray(GoldTextSchema)),
    }),
  ),
})

/** Decoded question-type manifest. */
export type QuestionTypeManifest = typeof QuestionTypeManifestSchema.Type

/** Decoded benchmark corpus manifest. */
export type CorpusManifest = typeof CorpusManifestSchema.Type

/** Decoded exact ground-truth location. */
export type GoldLocation = typeof GoldLocationSchema.Type

/** Ground truth given as a symbol or as an exact quote. */
export type GoldTarget = GoldLocation | typeof GoldTextSchema.Type

/** What collecting measurements needs, satisfied by both kinds of manifest. */
export type BenchmarkManifest = Omit<CorpusManifest, "questions"> & {
  readonly questions: ReadonlyArray<
    Omit<CorpusManifest["questions"][number], "queries" | "groundTruth"> & {
      readonly queries: Partial<typeof QueryFormsSchema.Type>
      readonly groundTruth: readonly GoldTarget[]
      /** Groups of `groundTruth`, of which each needs one hit. Without it, every target is needed. */
      readonly parts?: readonly (readonly GoldTarget[])[]
    }
  >
}

/** Query representation categories evaluated independently. */
export type QueryKind = keyof typeof QueryFormsSchema.Type
