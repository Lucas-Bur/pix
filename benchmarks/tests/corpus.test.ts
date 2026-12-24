import { expect, it } from "@effect/vitest"
import { Array, Effect, Schema } from "effect"

import type { ChunkingOptions } from "../../src/domain/ports.js"
import { CorpusManifestSchema, QUESTION_TYPES } from "../retrieval/corpus/manifest.js"
import { prepareCorpus } from "../retrieval/corpus/prepare.js"
import {
  loadCorpusManifests,
  loadNeededFilesManifests,
  loadQuestionTypeManifests,
  prepareRepository,
} from "../retrieval/corpus/repository.js"
import { describeGoldTarget, resolveGoldTargets } from "../retrieval/evaluation/metrics.js"

const validationChunkingOptions: ChunkingOptions = {
  maxTokens: Number.MAX_SAFE_INTEGER,
  overlapLines: 0,
  countTokens: () => Effect.succeed(0),
  onDiagnostic: () => Effect.void,
}

it("rejects benchmark questions without exact ground truth", () => {
  expect(() =>
    Schema.decodeUnknownSync(CorpusManifestSchema)({
      schemaVersion: 2,
      id: "fixture",
      repository: "owner/repository",
      revision: "abc123",
      language: "TypeScript",
      size: "small",
      includeRoots: ["src"],
      excludePaths: [],
      extensions: [".ts"],
      questions: [
        {
          id: "missing-ground-truth",
          queries: {
            identifier: "target",
            searchPhrase: "target",
            naturalQuestion: "Where is target?",
            agentTask: "Find target",
          },
          category: "navigation",
          difficulty: "easy",
          groundTruth: [],
        },
      ],
    }),
  ).toThrow()
})

// This validation intentionally reads real pinned checkouts; memfs is used by other adapter tests.
it.effect("resolves every authored gold symbol in each pinned corpus", () =>
  Effect.gen(function* () {
    const manifests = yield* loadCorpusManifests()
    expect(manifests).toHaveLength(6)
    expect(manifests.every((manifest) => manifest.questions.length === 15)).toBe(true)

    for (const manifest of manifests) {
      const repositoryPath = yield* prepareRepository(manifest)
      const corpus = yield* prepareCorpus(repositoryPath, manifest, validationChunkingOptions)
      const unresolved = manifest.questions.flatMap((question) =>
        resolveGoldTargets(question.groundTruth, corpus.chunks, corpus.identifiersByChunk).flatMap(
          (targets, index) =>
            targets.size === 0
              ? [
                  `${question.id}: ${question.groundTruth[index].file}::${question.groundTruth[index].symbol}`,
                ]
              : [],
        ),
      )
      expect(unresolved, `${manifest.id} unresolved gold targets`).toEqual([])
    }
  }),
)

it.effect("has several questions of every type", () =>
  Effect.gen(function* () {
    const manifests = yield* loadQuestionTypeManifests()
    const questions = manifests.flatMap((manifest) => manifest.questions)
    for (const type of QUESTION_TYPES) {
      expect(questions.filter(({ category }) => category === type).length, type).toBeGreaterThan(3)
    }
  }),
)

it.effect("resolves the gold of every question type and finds quotes only once", () =>
  Effect.gen(function* () {
    for (const manifest of yield* loadQuestionTypeManifests()) {
      const repositoryPath = yield* prepareRepository(manifest)
      const corpus = yield* prepareCorpus(repositoryPath, manifest, validationChunkingOptions)
      const targets = manifest.questions.flatMap(({ groundTruth }) => groundTruth)
      for (const target of targets) {
        const [chunks] = resolveGoldTargets([target], corpus.chunks, corpus.identifiersByChunk)
        expect(chunks?.size, describeGoldTarget(target)).toBeGreaterThan(0)
      }
      const text = corpus.chunks.map((chunk) => chunk.text).join("\n")
      const quotes = targets.flatMap((target) => ("text" in target ? target.text : []))
      expect(quotes.filter((quote) => text.split(quote).length !== 2)).toEqual([])
    }
  }),
)

it.effect("finds every quote of the needed files once in its file and in at least one chunk", () =>
  Effect.gen(function* () {
    const manifests = yield* loadNeededFilesManifests()
    expect(manifests).toHaveLength(12)
    expect(manifests.every(({ questions }) => questions.length === 15)).toBe(true)

    for (const manifest of manifests) {
      const repositoryPath = yield* prepareRepository(manifest)
      const corpus = yield* prepareCorpus(repositoryPath, manifest, validationChunkingOptions)
      const text = Array.groupBy(corpus.chunks, ({ file }) => file)
      const wrong = manifest.questions.flatMap(({ id, groundTruth }) =>
        groundTruth.flatMap((target) => {
          const chunks = text[target.file] ?? []
          const quote = "text" in target ? target.text : ""
          const found =
            chunks
              .map((chunk) => chunk.text)
              .join("\n")
              .split(quote).length - 1
          return found === 1 ? [] : [`${id}: ${describeGoldTarget(target)} (${found})`]
        }),
      )
      expect(wrong, manifest.id).toEqual([])
    }
  }),
)
