import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

const model = "jinaai/jina-embeddings-v2-base-code"
const warmupRuns = 3
const measuredRuns = 20
const [backend, device, modelFile] = process.argv.slice(2)
const llama = backend === "llama"
const gpuLayers = process.env.PIX_BENCH_GPU_LAYERS ?? "0"
const llamaDevice = process.env.PIX_BENCH_LLAMA_DEVICE
if (!device || !(backend === "fp32" || backend === "q8" || (llama && modelFile))) {
  throw new Error(
    "Usage: node benchmarks/code-embedding.mjs fp32|q8 DEVICE, or llama LLAMA_SERVER GGUF",
  )
}

const blocks = await Promise.all(
  [
    "src/services/embedder.ts",
    "src/application/bench-project.ts",
    "src/domain/models.ts",
    "src/commands/bench.ts",
  ].map((file) => readFile(file, "utf8")),
)
const workloads = [
  ["query", ["where does pix validate the token limit before embedding a code chunk?"]],
  ["short", blocks.map((code) => code.slice(0, 480))],
  ["long", blocks.map((code) => code.slice(0, 1_850))],
]

const serverUrl = "http://127.0.0.1:18937"
const request = async (path, body) => {
  const response = await fetch(serverUrl + path, {
    ...(body && {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(await response.text())
  return response.json()
}

let server
try {
  const start = performance.now()
  let embed
  let countTokens
  if (llama) {
    server = spawn(
      resolve(device),
      [
        "-m",
        resolve(modelFile),
        "--host",
        "127.0.0.1",
        "--port",
        "18937",
        "--embeddings",
        "--pooling",
        "mean",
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
        "-ngl",
        gpuLayers,
        ...(llamaDevice ? ["--device", llamaDevice] : []),
      ],
      { stdio: ["ignore", "ignore", "inherit"], windowsHide: true },
    )
    let launchError
    server.on("error", (error) => {
      launchError = error
    })
    while (true) {
      if (launchError) throw launchError
      if (server.exitCode !== null || performance.now() - start > 30_000) {
        throw new Error("llama-server did not become ready")
      }
      if (
        await request("/health").then(
          () => true,
          () => false,
        )
      )
        break
      await delay(50)
    }
    embed = async (texts) => {
      const { data } = await request("/v1/embeddings", { input: texts })
      return data.sort((a, b) => a.index - b.index).map(({ embedding }) => embedding)
    }
    countTokens = async (text) => {
      const { tokens } = await request("/tokenize", {
        content: text,
        add_special: true,
        parse_special: false,
      })
      return tokens.length
    }
  } else {
    const { env, pipeline } = await import("@huggingface/transformers")
    env.cacheDir = resolve(".pix/cache")
    env.allowRemoteModels = false
    const extractor = await pipeline("feature-extraction", model, { dtype: backend, device })
    countTokens = (text) =>
      extractor.tokenizer(text, {
        add_special_tokens: true,
        truncation: false,
        return_tensor: false,
      }).input_ids.length
    embed = async (texts) => {
      for (const text of texts) {
        if (countTokens(text) > 2048) throw new Error("Input exceeds the pix token limit")
      }
      const tensor = await extractor(texts, { pooling: "mean", normalize: false })
      return tensor.tolist()
    }
  }
  const startupMs = performance.now() - start

  const measurements = []
  for (const [workload, texts] of workloads) {
    const tokens = await Promise.all(texts.map(countTokens))
    for (const batchSize of texts.length === 1 ? [1] : [1, 4]) {
      const batches = batchSize === 1 ? texts.map((text) => [text]) : [texts]
      const times = []
      for (let i = 0; i < warmupRuns + measuredRuns; i++) {
        const batch = batches[i % batches.length]
        const before = performance.now()
        const vectors = await embed(batch)
        const elapsed = performance.now() - before
        if (
          vectors.length !== batchSize ||
          vectors.some((v) => v.length !== 768 || !v.every(Number.isFinite))
        ) {
          throw new Error("Unexpected Jina embeddings")
        }
        if (i >= warmupRuns) times.push(elapsed)
      }
      times.sort((a, b) => a - b)
      measurements.push({
        workload,
        tokens,
        batchSize,
        p50Ms: (times[measuredRuns / 2 - 1] + times[measuredRuns / 2]) / 2,
        p95Ms: times[Math.ceil(measuredRuns * 0.95) - 1],
        textsPerSecond: (batchSize * times.length * 1000) / times.reduce((a, b) => a + b, 0),
      })
    }
  }
  const runtime = llama ? { executable: device, modelFile, gpuLayers, llamaDevice } : { device }
  console.log(JSON.stringify({ backend, ...runtime, startupMs, measurements }, null, 2))
} finally {
  server?.kill()
}
