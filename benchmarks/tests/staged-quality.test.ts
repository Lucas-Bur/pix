import { spawn } from "node:child_process"
import { writeFile } from "node:fs/promises"
import { setTimeout as delay } from "node:timers/promises"

import { env } from "@huggingface/transformers"
import { Effect } from "effect"
import { expect, test } from "vite-plus/test"

import { DEFAULT_CONFIG } from "../../src/domain/config.js"
import type { RankedChunk } from "../../src/domain/ports.js"
import { Embedder } from "../../src/domain/ports.js"
import { PRODUCTION_COMPATIBILITY_CONFIG } from "../../src/domain/retrieval.js"
import { buildRoutingEvidence, routeWithEvidence } from "../../src/lib/retrieval/evidence-router.js"
import { fuseRankings } from "../../src/lib/retrieval/fusion.js"
import { llamaEmbedderLayer } from "../../src/services/llama-embedder.js"
import { loadCorpusManifests } from "../retrieval/corpus/repository.js"
import { collectBenchmarkData } from "../retrieval/evaluation/collect.js"
import { assignGroupedFolds } from "../retrieval/evaluation/folds.js"
import {
  normalizedDiscountedCumulativeGain,
  recallAt,
  reciprocalRank,
  successAt,
} from "../retrieval/evaluation/metrics.js"
import type { WeightSearchSample } from "../retrieval/evaluation/weight-search.js"

const jina = "jinaai/jina-embeddings-v2-base-code"
const codeQuery =
  "Instruct: Given a question, retrieve code that can help answer the question.\nQuery: "
const models = [
  {
    name: "F2LLM-v2-80M",
    file: "f2llm-v2-80m-mrad-q8_0.gguf",
    dims: 320,
    pooling: "last",
    queryPrefix: codeQuery,
  },
  {
    name: "Bekko-a25m",
    file: "bekko-embedding-v1-a25m-Q8_0.gguf",
    dims: 384,
    pooling: "mean",
    queryPrefix: "",
  },
  {
    name: "Qwen3-Embedding-0.6B",
    file: "qwen3-embedding-0.6b-q8_0.gguf",
    dims: 1024,
    pooling: "last",
    queryPrefix: codeQuery,
  },
] as const
const port = process.env.PIX_STAGED_PORT ?? "18941"
const url = `http://127.0.0.1:${port}`
const batchSize = 8
const candidateDepth = 100

const metrics = (ranking: readonly RankedChunk[], targets: WeightSearchSample["targets"]) => ({
  ndcg10: normalizedDiscountedCumulativeGain(ranking, targets, 10),
  ndcg20: normalizedDiscountedCumulativeGain(ranking, targets, 20),
  recall20: recallAt(ranking, targets, 20),
  recall50: recallAt(ranking, targets, 50),
  recall100: recallAt(ranking, targets, candidateDepth),
  success100: Number(successAt(ranking, targets, candidateDepth)),
  mrr20: reciprocalRank(ranking.slice(0, 20), targets),
})

const evaluate = (sample: WeightSearchSample, dense: readonly RankedChunk[]) => {
  const config = PRODUCTION_COMPATIBILITY_CONFIG
  const rankings = { ...sample.rankings, dense }
  const evidence = buildRoutingEvidence(sample.query, rankings, sample.termCoverage)
  const fused = fuseRankings(
    config.fusion,
    rankings,
    routeWithEvidence(evidence, config),
    config.candidateDepth,
  )
  const candidates = fused.slice(0, candidateDepth)
  return {
    repo: sample.repository,
    intent: sample.intentId,
    kind: sample.queryKind,
    query: sample.query,
    targets: sample.targets.map((target) => [...target]),
    dense: metrics(dense, sample.targets),
    fused: metrics(candidates, sample.targets),
    candidates: candidates.map(({ chunkIndex }) => chunkIndex),
  }
}

const normalize = (vector: Float32Array) => {
  const norm = Math.hypot(...vector)
  if (!(norm > 0) || !Number.isFinite(norm)) throw new Error("Invalid Dense vector norm")
  return vector.map((value) => value / norm)
}

const rank = (query: Float32Array, chunks: readonly Float32Array[]): RankedChunk[] =>
  chunks
    .map((chunk, chunkIndex) => {
      let score = 0
      for (let i = 0; i < query.length; i++) score += query[i]! * chunk[i]!
      return { chunkIndex, score }
    })
    .sort((a, b) => b.score - a.score || a.chunkIndex - b.chunkIndex)

const runModel = async (model: (typeof models)[number], samples: readonly WeightSearchSample[]) => {
  const process = spawn(
    ".pix/llama-b13559/llama-server.exe",
    [
      "-m",
      `.pix/${model.file}`,
      "--alias",
      model.name,
      "--host",
      "127.0.0.1",
      "--port",
      port,
      "--embeddings",
      "--pooling",
      model.pooling,
      "--parallel",
      "1",
      "-c",
      "2048",
      "-b",
      "2048",
      "-ub",
      "2048",
      "-t",
      "6",
      "--device",
      "Vulkan0",
      "-ngl",
      "99",
      "--log-verbosity",
      "2",
    ],
    { stdio: ["ignore", "ignore", "inherit"], windowsHide: true },
  )
  let spawnError: Error | undefined
  process.on("error", (error) => {
    spawnError = error
  })
  try {
    let ready = false
    for (let i = 0; i < 300 && !ready; i++) {
      if (spawnError) throw spawnError
      if (process.exitCode !== null) throw new Error(`${model.name} server exited`)
      ready = await fetch(url + "/health", { signal: AbortSignal.timeout(1000) }).then(
        (response) => response.ok,
        () => false,
      )
      if (!ready) await delay(100)
    }
    if (!ready) throw new Error(`${model.name} server did not start`)
    const server = {
      url,
      artifact: model.file,
      dimensions: model.dims,
      maxInputTokens: 2048,
      queryPrefix: model.queryPrefix,
    }
    const started = performance.now()
    const rows = await Effect.runPromise(
      Effect.gen(function* () {
        const embedder = yield* Embedder
        const vectors = new Map<string, Float32Array[]>()
        const scores = []
        for (const sample of samples) {
          let chunks = vectors.get(sample.repository)
          if (!chunks) {
            chunks = []
            for (let i = 0; i < sample.chunks.length; i += batchSize) {
              const batch = sample.chunks.slice(i, i + batchSize).map((chunk) => chunk.text)
              for (const { vector } of yield* embedder.batch(batch)) chunks.push(normalize(vector))
            }
            vectors.set(sample.repository, chunks)
            console.info(
              `${model.name}: embedded ${chunks.length} chunks from ${sample.repository}`,
            )
          }
          const query = normalize((yield* embedder.embed(sample.query)).vector)
          scores.push(evaluate(sample, rank(query, chunks)))
        }
        return scores
      }).pipe(
        Effect.provide(
          llamaEmbedderLayer(
            {
              ...DEFAULT_CONFIG.embedder,
              model: model.name,
              dtype: "q8",
              batchSize,
              llamaServer: server,
            },
            server,
          ),
        ),
      ),
    )
    return { model: model.name, durationMs: performance.now() - started, rows }
  } finally {
    process.kill()
    if (process.exitCode === null && process.signalCode === null) {
      await new Promise<void>((resolve) => process.once("close", () => resolve()))
    }
  }
}

test.runIf(process.env.PIX_RUN_STAGED_QUALITY === "1")(
  "compares the two retrieval objectives on identical authored pix queries",
  async () => {
    env.cacheDir = ".pix/cache"
    const corpusIds = (process.env.PIX_STAGED_REPOS ?? "fd,fastapi,t3code").split(",")
    const manifests = (await Effect.runPromise(loadCorpusManifests())).filter(({ id }) =>
      corpusIds.includes(id),
    )
    expect(manifests.map(({ id }) => id).sort()).toEqual([...corpusIds].sort())
    const benchmark = await Effect.runPromise(
      collectBenchmarkData(manifests, [jina], assignGroupedFolds(manifests, 5)),
    )
    const samples = benchmark.samplesByModel.get(jina)!
    expect(samples).toHaveLength(manifests.length * 60)
    const corpora = Object.fromEntries(
      benchmark.repositories.map(({ id }) => [
        id,
        samples.find((sample) => sample.repository === id)!.chunks.map(({ text }) => text),
      ]),
    )
    const runs = [
      {
        model: "Jina-v2-Code-ONNX-FP32",
        durationMs: null as number | null,
        rows: samples.map((sample) => evaluate(sample, sample.rankings.dense)),
      },
    ]
    const save = () =>
      writeFile(
        process.env.PIX_STAGED_DENSE_OUTPUT ?? ".pix/staged-dense-quality.json",
        JSON.stringify({
          repositories: benchmark.repositories,
          chunkTokens: benchmark.chunkTokens,
          baselineEmbeddingRuns: benchmark.embeddingRuns,
          corpora,
          runs,
        }),
      )
    await save()
    for (const model of models) {
      runs.push(await runModel(model, samples))
      await save()
    }
  },
)
