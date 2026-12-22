import { execFile, spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { access, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { availableParallelism } from "node:os"
import { delimiter, join, resolve } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { setTimeout as delay } from "node:timers/promises"
import { promisify } from "node:util"

import { Effect, Redacted } from "effect"

import type { ChannelDevice } from "../domain/device.js"
import { ModelLoadError } from "../domain/errors.js"
import { LLAMA_SPARSE_DOCUMENT_MODEL, LLAMA_SPARSE_DOCUMENT_REVISION } from "../domain/sparse.js"
import { modelDirectory } from "../lib/model-directory.js"

const release = "b13559"
const archiveHashes = {
  vulkan: "4d21c498e36e6ae685ad5a42deffb3b1824957e4fce7b522069fa341ee137031",
  cpu: "12006875947be52fd210d0b764162e86838ad7624d6e837f9978f5da8a8c8344",
}
const hf = "https://huggingface.co/"

/** One GGUF file pix can serve, downloaded directly or converted from a pinned checkpoint. */
interface Artifact {
  readonly name: string
  readonly source: string
  /** SHA-256 of the downloaded source. */
  readonly hash: string
  readonly pooling: "last" | "mean" | "rank" | "none"
  /** Parallel sequence slots; the context window is split between them. */
  readonly slots?: number
  /** Set when `source` is a safetensors checkpoint that pix converts locally. */
  readonly checkpoint?: {
    readonly name: string
    /** SHA-256 of the converted GGUF. The conversion is deterministic. */
    readonly convertedHash: string
    readonly layers: number
    readonly heads: number
  }
}

const artifacts: Readonly<Record<string, Artifact>> = {
  "f2llm-v2-80m": {
    name: "f2llm-v2-80m-mrad-q8_0.gguf",
    source:
      "mradermacher/F2LLM-v2-80M-GGUF/resolve/f39be191bbbd6d6f13894d53d63c8291d7b31182/F2LLM-v2-80M.Q8_0.gguf",
    hash: "fb2a92e51dba7120d5369704502520814775b27c116d27ed039690106bf224ee",
    pooling: "last",
  },
  "bekko-a25m": {
    name: "bekko-embedding-v1-a25m-Q8_0.gguf",
    source:
      "hotchpotch/bekko-embedding-v1-a25m-GGUF/resolve/e66a79ccc629ecce20a9c54c55bf3d5a8d7a4b13/bekko-embedding-v1-a25m-Q8_0.gguf",
    hash: "f905325002c0ac60729f0abefaf5ea515a8e233f74fe07445ec2a613b5694795",
    pooling: "mean",
  },
  "qwen3-embedding-0.6b": {
    name: "qwen3-embedding-0.6b-q8_0.gguf",
    source:
      "Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/370f27d7550e0def9b39c1f16d3fbaa13aa67728/Qwen3-Embedding-0.6B-Q8_0.gguf",
    hash: "06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439",
    pooling: "last",
  },
  "jina-v2-code": {
    name: "jina-code-q8_0.gguf",
    source:
      "ggml-org/jina-embeddings-v2-base-code-Q8_0-GGUF/resolve/05e79e9a6c8b99491e92ebb28d753268f8601e3c/jina-embeddings-v2-base-code-q8_0.gguf",
    hash: "3bd1722f09350209aa3ada93df55882666c58194bfbbbe81c30545d731cb4e7a",
    pooling: "mean",
  },
  "bge-reranker-v2-m3": {
    name: "bge-reranker-v2-m3-Q4_K_M.gguf",
    source: "gpustack/bge-reranker-v2-m3-GGUF/resolve/3093af0/bge-reranker-v2-m3-Q4_K_M.gguf",
    hash: "e186a244ed455b4ab66ec64339ce7427a6ae13f5c0b5e544de96e50f0f8b3673",
    pooling: "rank",
  },
  [LLAMA_SPARSE_DOCUMENT_MODEL]: {
    name: "opensearch-sparse-doc-v2-mini-f32.gguf",
    source: `${LLAMA_SPARSE_DOCUMENT_MODEL}/resolve/${LLAMA_SPARSE_DOCUMENT_REVISION}/model.safetensors`,
    hash: "d90a4233e0ca352cf73d6c3adf3c41fac7fee9a49ccd9ee3e806a86c1e05368a",
    pooling: "none",
    // The JSON response takes longer than the inference, so parallel requests triple the throughput.
    slots: 4,
    checkpoint: {
      name: "opensearch-sparse-doc-v2-mini.safetensors",
      convertedHash: "4b65430031a00c7c9e2a7a833e32d7d8b997d8f612bff78f75c8f7287d0f978c",
      layers: 6,
      heads: 12,
    },
  },
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  )

const verifyFile = async (path: string, expected: string, signal: AbortSignal) => {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
  if (hash.digest("hex") !== expected) throw new Error(`Unexpected SHA-256 for ${path}`)
}

/** Fetch a pinned file once. It only reaches `path` after its hash matched. */
const ensureDownload = async (path: string, url: string, hash: string, signal: AbortSignal) => {
  if (await exists(path)) return
  const temporary = `${path}.${randomUUID()}.part`
  try {
    const response = await fetch(url, { signal })
    if (!response.ok || !response.body)
      throw new Error(`Download failed (${response.status}): ${url}`)
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary), { signal })
    await verifyFile(temporary, hash, signal)
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}

/** Download the model, converting a checkpoint once, and return the paths of both files. */
const ensureModel = async (root: string, artifact: Artifact, signal: AbortSignal) => {
  const file = join(root, artifact.name)
  const { checkpoint } = artifact
  const source = checkpoint ? join(root, checkpoint.name) : file
  await ensureDownload(source, hf + artifact.source, artifact.hash, signal)
  if (checkpoint && !(await exists(file))) {
    const { maskedLanguageModelToGguf, readSafetensors } =
      await import("../lib/sparse/masked-lm-gguf.js")
    const gguf = maskedLanguageModelToGguf(readSafetensors(await readFile(source)), checkpoint)
    const temporary = `${file}.${randomUUID()}.part`
    try {
      await writeFile(temporary, gguf, { signal })
      await verifyFile(temporary, checkpoint.convertedHash, signal)
      await rename(temporary, file)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  return { file, source }
}

const findBinary = async (root: string, signal: AbortSignal) => {
  const windows = process.platform === "win32"
  const executable = windows ? "llama-server.exe" : "llama-server"
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue
    const path = resolve(dir, executable)
    if (await exists(path)) return path
  }
  if (!windows || process.arch !== "x64") {
    throw new Error(
      "Install llama-server on PATH or configure an existing server with --server-url.",
    )
  }
  const vulkan = await exists(
    join(process.env.SystemRoot ?? "C:\\Windows", "System32", "vulkan-1.dll"),
  )
  const flavor = vulkan ? "vulkan" : "cpu"
  const directory = join(root, vulkan ? `llama-${release}` : `llama-${release}-cpu`)
  const binary = join(directory, executable)
  if (await exists(binary)) return binary
  const archive = join(root, `llama-${flavor}.zip`)
  const url = `https://github.com/ggml-org/llama.cpp/releases/download/${release}/llama-${release}-bin-win-${flavor}-x64.zip`
  await ensureDownload(archive, url, archiveHashes[flavor], signal)
  const temporary = `${directory}.${randomUUID()}.part`
  await mkdir(temporary)
  try {
    await promisify(execFile)("tar.exe", ["-xf", archive, "-C", temporary], {
      windowsHide: true,
      signal,
    })
    await access(join(temporary, executable))
    await rename(temporary, directory).catch(async (error: unknown) => {
      if (!(await exists(binary))) throw error
    })
  } finally {
    await rm(temporary, { force: true, recursive: true })
  }
  return binary
}

const localPort = () =>
  new Promise<number>((resolvePort, reject) => {
    const socket = createServer()
    socket.once("error", reject)
    socket.listen(0, "127.0.0.1", () => {
      const address = socket.address()
      socket.close((error) => {
        if (error || address === null || typeof address === "string")
          return reject(error ?? new Error("Could not allocate a loopback port"))
        resolvePort(address.port)
      })
    })
  })

/** Start one local preset on an isolated port and release its process with the caller's scope. */
export const startManagedLlama = (model: string, useCpu = false) =>
  Effect.gen(function* () {
    const fail = (cause: unknown) =>
      new ModelLoadError({
        model,
        message: `Could not start ${model}: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      })
    const artifact = artifacts[model]
    if (!artifact) return yield* fail("No managed GGUF preset exists for this model")

    const { binary, file, source, port } = yield* Effect.tryPromise({
      try: async (signal) => {
        const root = modelDirectory()
        await mkdir(root, { recursive: true })
        const binary = await findBinary(root, signal)
        const { file, source } = await ensureModel(root, artifact, signal)
        return { binary, file, source, port: await localPort() }
      },
      catch: fail,
    })
    // One sequence slot serves one batch at a time unless the artifact asks for more.
    // Keep individual inputs within a single microbatch, including encoder attention and pooling.
    const context = artifact.pooling === "rank" ? "8192" : "2048"
    const baseUrl = `http://127.0.0.1:${port}`
    const apiKey = Redacted.make(randomUUID())
    const server = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const child = spawn(
          binary,
          [
            "-m",
            file,
            "--alias",
            model,
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
            artifact.pooling === "rank" ? "--reranking" : "--embeddings",
            "--pooling",
            artifact.pooling,
            "--parallel",
            String(artifact.slots ?? 1),
            "-c",
            context,
            "-b",
            context,
            "-ub",
            context,
            "-ngl",
            useCpu ? "0" : "99",
            // One thread per core stalls as soon as another program needs a core, because llama.cpp
            // waits for its slowest thread at every step.
            ...(process.env.LLAMA_ARG_THREADS
              ? []
              : ["--threads", String(Math.ceil(availableParallelism() / 2))]),
            "--api-key",
            Redacted.value(apiKey),
            // The device lines read below are only printed from this level on.
            "--verbosity",
            "4",
          ],
          { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] },
        )
        let error = ""
        let backend: string | undefined
        let offloaded = false
        child.on("error", (cause) => {
          error = cause.message
        })
        child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
          error += chunk
          backend ??= /using device ([A-Za-z]+)/.exec(error)?.[1]
          offloaded ||= /offloaded [1-9]\d*\/\d+ layers to GPU/.test(error)
          error = error.slice(-1600)
        })
        return {
          process: child,
          detail: () => error.trim(),
          device: (): ChannelDevice => {
            if (backend && offloaded) return { device: backend.toLowerCase(), fallbacks: [] }
            const reason = backend
              ? `llama-server kept all layers off ${backend}`
              : "llama-server found no GPU device"
            return { device: "cpu", fallbacks: useCpu ? [] : [{ device: "gpu", reason }] }
          },
        }
      }),
      ({ process }) =>
        Effect.sync(() => {
          process.kill()
        }),
    )
    yield* Effect.tryPromise({
      try: async (signal) => {
        for (let attempt = 0; attempt < 1200; attempt++) {
          if (
            server.process.pid === undefined ||
            server.process.exitCode !== null ||
            server.process.signalCode !== null
          )
            throw new Error(server.detail() || "llama-server exited during startup")
          const response = await fetch(`${baseUrl}/health`, {
            signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
            redirect: "error",
          }).catch(() => undefined)
          await response?.body?.cancel()
          if (response?.ok) return
          await delay(50, undefined, { signal })
        }
        throw new Error(`llama-server startup timed out. ${server.detail()}`)
      },
      catch: fail,
    })
    return { url: baseUrl, apiKey, device: server.device(), source }
  })
