import { readFile, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"

import { AutoTokenizer } from "@huggingface/transformers"
import { Schema } from "effect"
import { expect, test } from "vite-plus/test"

import type { RankedChunk } from "../../src/domain/ports.js"
import {
  normalizedDiscountedCumulativeGain,
  recallAt,
  reciprocalRank,
} from "../retrieval/evaluation/metrics.js"

const directory = ".pix/lateon-code-edge"
const modelConfig = Schema.Struct({
  query_prefix_id: Schema.Int,
  document_prefix_id: Schema.Int,
  query_length: Schema.Int,
  document_length: Schema.Int,
  embedding_dim: Schema.Int,
  do_lower_case: Schema.Boolean,
  skiplist_words: Schema.Array(Schema.String),
})
const baseline = Schema.Struct({
  corpora: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  runs: Schema.Array(
    Schema.Struct({
      model: Schema.String,
      rows: Schema.Array(
        Schema.Struct({
          repo: Schema.String,
          intent: Schema.String,
          kind: Schema.String,
          query: Schema.String,
          targets: Schema.Array(Schema.Array(Schema.Int)),
          candidates: Schema.Array(Schema.Int),
        }),
      ),
    }),
  ),
})

const maxSim = (query: Float32Array, document: Float32Array, dims: number) => {
  let score = 0
  for (let i = 0; i < query.length; i += dims) {
    let best = -Infinity
    for (let j = 0; j < document.length; j += dims) {
      let dot = 0
      for (let d = 0; d < dims; d++) dot += query[i + d]! * document[j + d]!
      best = Math.max(best, dot)
    }
    score += best
  }
  return score
}

test.runIf(process.env.PIX_RUN_STAGED_QUALITY === "1")(
  "reranks the fixed candidate pools via the published LateOn INT8 graph",
  async () => {
    const { corpora, runs } = Schema.decodeUnknownSync(Schema.fromJsonString(baseline))(
      await readFile(
        process.env.PIX_STAGED_DENSE_OUTPUT ?? ".pix/staged-dense-quality.json",
        "utf8",
      ),
    )
    expect(runs).toHaveLength(4)
    const config = Schema.decodeUnknownSync(Schema.fromJsonString(modelConfig))(
      await readFile(`${directory}/onnx_config.json`, "utf8"),
    )
    const tokenizer = await AutoTokenizer.from_pretrained(directory, { local_files_only: true })
    const skiplist = new Set(
      tokenizer.convert_tokens_to_ids([...config.skiplist_words]).map(BigInt),
    )
    const ort = createRequire(import.meta.resolve("@huggingface/transformers"))("onnxruntime-node")
    const session = await ort.InferenceSession.create(`${directory}/model_int8.onnx`, {
      intraOpNumThreads: 4,
      interOpNumThreads: 1,
    })
    const dims = config.embedding_dim
    const batchSize = 8
    const encode = async (texts: readonly string[], query: boolean): Promise<Float32Array[]> => {
      const prefix = BigInt(query ? config.query_prefix_id : config.document_prefix_id)
      const limit = query ? config.query_length : config.document_length
      const embeds: Float32Array[] = []
      for (let start = 0; start < texts.length; start += batchSize) {
        const batch = texts.slice(start, start + batchSize)
        const tokens = tokenizer(
          batch.map((text) => (config.do_lower_case ? text.toLowerCase() : text)),
          {
            padding: true,
            truncation: true,
            max_length: limit - 1,
          },
        )
        const ids = tokens.input_ids.tolist()
        const masks = tokens.attention_mask.tolist()
        const width = ids[0]!.length + 1
        const prefixedIds = BigInt64Array.from(
          ids.flatMap((row) => [row[0]!, prefix, ...row.slice(1)].map(BigInt)),
        )
        const prefixedMask = BigInt64Array.from(
          masks.flatMap((row) => [row[0]!, 1n, ...row.slice(1)].map(BigInt)),
        )
        const { output } = await session.run({
          input_ids: new ort.Tensor("int64", prefixedIds, [batch.length, width]),
          attention_mask: new ort.Tensor("int64", prefixedMask, [batch.length, width]),
        })
        const values = output.data
        if (!(values instanceof Float32Array) || values.length !== batch.length * width * dims) {
          throw new Error("Unexpected LateOn projected token output")
        }
        for (let index = 0; index < batch.length; index++) {
          const vectors = new Float32Array(width * dims)
          let length = 0
          for (let token = index * width; token < (index + 1) * width; token++) {
            if (prefixedMask[token] === 0n || (!query && skiplist.has(prefixedIds[token]!)))
              continue
            const vector = values.subarray(token * dims, (token + 1) * dims)
            const norm = Math.hypot(...vector)
            if (!(norm > 0) || !Number.isFinite(norm))
              throw new Error("Invalid LateOn token vector")
            for (let d = 0; d < dims; d++) vectors[length++] = vector[d]! / norm
          }
          if (length === 0) throw new Error("LateOn returned an empty token vector sequence")
          embeds.push(vectors.subarray(0, length))
        }
      }
      return embeds
    }
    const depths = [20, 50, 100] as const
    const results = []
    const latencies = []
    const before = performance.now()
    let tokenBytes = 0
    try {
      for (const [repo, chunks] of Object.entries(corpora)) {
        const samples = runs.flatMap(({ model, rows }) =>
          rows.filter((row) => row.repo === repo).map((row) => ({ ...row, model })),
        )
        const candidateIds = [...new Set(samples.flatMap(({ candidates }) => candidates))]
        const projected = await encode(
          candidateIds.map((id) => chunks[id]!),
          false,
        )
        const documents = new Map(candidateIds.map((id, i) => [id, projected[i]!]))
        tokenBytes += projected.reduce((sum, vector) => sum + vector.length * 4, 0)
        const queryTexts = [...new Set(samples.map(({ query }) => query))]
        const queryVectors = await encode(queryTexts, true)
        const queries = new Map(queryTexts.map((query, i) => [query, queryVectors[i]!]))
        console.info(
          `LateOn: encoded ${documents.size} unique ${repo} candidates and ${queries.size} queries`,
        )
        const scores = new Map<string, Map<number, number>>()
        for (const sample of samples) {
          const query = queries.get(sample.query)!
          const cached = scores.get(sample.query) ?? new Map<number, number>()
          scores.set(sample.query, cached)
          const ranked = sample.candidates.map((chunkIndex): RankedChunk => {
            const score = cached.get(chunkIndex) ?? maxSim(query, documents.get(chunkIndex)!, dims)
            cached.set(chunkIndex, score)
            return { chunkIndex, score }
          })
          const targets = sample.targets.map((target) => new Set(target))
          for (const depth of depths) {
            const reranked = ranked.slice(0, depth).sort((a, b) => b.score - a.score)
            results.push({
              model: sample.model,
              repo,
              intent: sample.intent,
              kind: sample.kind,
              depth,
              recallPool: recallAt(ranked, targets, depth),
              ndcg10: normalizedDiscountedCumulativeGain(reranked, targets, 10),
              ndcg20: normalizedDiscountedCumulativeGain(reranked, targets, 20),
              recall20: recallAt(reranked, targets, 20),
              mrr20: reciprocalRank(reranked.slice(0, 20), targets),
            })
          }
        }
        const representatives = samples.filter(
          ({ model, kind }) => model === runs[0]!.model && kind === "naturalQuestion",
        )
        for (const sample of [representatives[0]!, representatives[7]!]) {
          for (const depth of depths) {
            const start = performance.now()
            const [query] = await encode([sample.query], true)
            const docs = await encode(
              sample.candidates.slice(0, depth).map((id) => chunks[id]!),
              false,
            )
            for (const document of docs) maxSim(query!, document, dims)
            latencies.push({
              repo,
              depth,
              candidates: docs.length,
              durationMs: performance.now() - start,
            })
          }
        }
      }
      await writeFile(
        process.env.PIX_STAGED_LATEON_OUTPUT ?? ".pix/staged-lateon-quality.json",
        JSON.stringify({
          model: "lightonai/LateOn-Code-edge@07ef20f INT8 ONNX CPU",
          durationMs: performance.now() - before,
          tokenBytes,
          results,
          latencies,
        }),
      )
    } finally {
      await session.release()
    }
  },
)
