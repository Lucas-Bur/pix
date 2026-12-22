import { EventEmitter } from "node:events"
import { join, resolve } from "node:path"
import { PassThrough, Readable, Writable } from "node:stream"

import { expect, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { afterEach, vi } from "vitest"

import { SPARSE_DOCUMENT_MODEL } from "../domain/sparse.js"
import { modelDirectory } from "../lib/model-directory.js"
import { startManagedLlama } from "./managed-llama.js"

const fake = vi.hoisted(() => ({
  files: new Set<string>(),
  args: [] as string[],
  apiKey: undefined as string | undefined,
  stopped: vi.fn(),
  corrupt: false,
  exitCode: null as number | null,
  log: "",
}))

vi.mock("node:fs/promises", () => ({
  access: async (path: string) => {
    if (!fake.files.has(path)) throw new Error("Missing file")
  },
  mkdir: async () => {},
  rename: async (from: string, to: string) => {
    fake.files.delete(from)
    if (to.endsWith("llama-b13559-cpu")) fake.files.add(join(to, "llama-server.exe"))
    else fake.files.add(to)
  },
  readFile: async () => new Uint8Array(),
  writeFile: async (path: string) => {
    fake.files.add(path)
  },
  rm: async (path: string) => {
    fake.files.delete(path)
  },
}))

vi.mock("node:fs", () => ({
  createReadStream: (path: string) => Readable.from([path]),
  createWriteStream: (path: string) =>
    new Writable({
      write(_chunk, _encoding, done) {
        fake.files.add(path)
        done()
      },
    }),
}))

vi.mock("node:crypto", () => ({
  randomUUID: () => "test-id",
  createHash: () => {
    let path = ""
    return {
      update: (value: string) => {
        path = value
      },
      digest: () =>
        fake.corrupt
          ? "corrupted"
          : path.includes(".zip")
            ? "12006875947be52fd210d0b764162e86838ad7624d6e837f9978f5da8a8c8344"
            : path.includes("sparse")
              ? path.includes(".safetensors")
                ? "d90a4233e0ca352cf73d6c3adf3c41fac7fee9a49ccd9ee3e806a86c1e05368a"
                : "4b65430031a00c7c9e2a7a833e32d7d8b997d8f612bff78f75c8f7287d0f978c"
              : "fb2a92e51dba7120d5369704502520814775b27c116d27ed039690106bf224ee",
    }
  },
}))

vi.mock("node:child_process", () => ({
  execFile: (_cmd: string, args: string[], _options: object, callback: (error: null) => void) => {
    fake.files.add(join(args[3]!, "llama-server.exe"))
    callback(null)
  },
  spawn: (_file: string, args: string[], { env }: { env: NodeJS.ProcessEnv }) => {
    fake.args = args
    fake.apiKey = env.LLAMA_API_KEY
    const stderr = new PassThrough()
    stderr.write(fake.log)
    const child = Object.assign(new EventEmitter(), {
      pid: 123,
      exitCode: fake.exitCode,
      signalCode: null,
      stderr,
      kill: fake.stopped,
    })
    return child
  },
}))

const convert = vi.hoisted(() => vi.fn(() => new Uint8Array()))
vi.mock("../lib/sparse/masked-lm-gguf.js", () => ({
  readSafetensors: vi.fn(),
  maskedLanguageModelToGguf: convert,
}))

const useFakeWindows = () => {
  vi.stubGlobal(
    "process",
    Object.create(process, {
      platform: { value: "win32" },
      arch: { value: "x64" },
    }),
  )
  vi.stubEnv("PATH", "")
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fake.files.clear()
  fake.stopped.mockClear()
  fake.args = []
  fake.corrupt = false
  fake.exitCode = null
  fake.log = ""
})

it.effect("provisions the pinned Windows assets and owns the server until its scope closes", () =>
  Effect.gen(function* () {
    useFakeWindows()
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/health") ? new Response(null, { status: 200 }) : new Response("asset"),
    )
    vi.stubGlobal("fetch", fetch)
    yield* Effect.scoped(
      Effect.gen(function* () {
        const { url, apiKey } = yield* startManagedLlama("f2llm-v2-80m", true)
        expect(url).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*$/)
        expect(fetch).toHaveBeenCalledWith(
          `${url}/health`,
          expect.objectContaining({ redirect: "error" }),
        )
        expect(fake.args).toEqual(expect.arrayContaining(["--embeddings", "last", "-ngl", "0"]))
        expect(fake.apiKey).toBe(Redacted.value(apiKey))
        expect(fake.args).not.toContain(fake.apiKey)
        expect(fake.stopped).not.toHaveBeenCalled()
      }),
    )
    expect(fake.stopped).toHaveBeenCalledOnce()
    expect(fetch.mock.calls.filter(([url]) => url.startsWith("https:"))).toHaveLength(2)
    yield* Effect.scoped(startManagedLlama("f2llm-v2-80m"))
    expect(fetch.mock.calls.filter(([url]) => url.startsWith("https:"))).toHaveLength(2)
  }),
)

it.effect("removes a corrupted download and never starts llama-server", () =>
  Effect.gen(function* () {
    useFakeWindows()
    fake.corrupt = true
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("corrupted")),
    )
    const error = yield* Effect.flip(Effect.scoped(startManagedLlama("f2llm-v2-80m")))
    expect(error.message).toContain("Unexpected SHA-256")
    expect(fake.files.size).toBe(0)
    expect(fake.args).toEqual([])
  }),
)

it.effect("reports unsupported presets and platforms before downloading", () =>
  Effect.gen(function* () {
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    vi.stubEnv("PATH", "")
    vi.stubGlobal(
      "process",
      Object.create(process, { platform: { value: "darwin" }, arch: { value: "x64" } }),
    )
    const unknown = yield* Effect.flip(Effect.scoped(startManagedLlama("unknown")))
    expect(unknown.message).toContain("No managed GGUF preset")
    const unsupported = yield* Effect.flip(Effect.scoped(startManagedLlama("f2llm-v2-80m")))
    expect(unsupported.message).toContain(
      "pix cannot install llama-server on Intel Macs, because llama.cpp publishes no build for them. Install llama.cpp yourself (brew install llama.cpp)",
    )
    expect(fetch).not.toHaveBeenCalled()
  }),
)

it.effect("uses a system server and reports its startup failure while releasing the process", () =>
  Effect.gen(function* () {
    const directory = resolve("fixture-bin")
    vi.stubEnv("PATH", directory)
    const executable = process.platform === "win32" ? "llama-server.exe" : "llama-server"
    fake.files.add(join(directory, executable))
    fake.files.add(join(modelDirectory(), "f2llm-v2-80m-mrad-q8_0.gguf"))
    fake.exitCode = 1
    const fetch = vi.fn()
    vi.stubGlobal("fetch", fetch)
    const error = yield* Effect.flip(Effect.scoped(startManagedLlama("f2llm-v2-80m")))
    expect(error.message).toContain("llama-server exited during startup")
    expect(fake.stopped).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
  }),
)

it.effect("reports the backend llama-server offloaded to and why it stayed on the CPU", () =>
  Effect.gen(function* () {
    useFakeWindows()
    const fetch = vi.fn(async () => {
      await new Promise((done) => setImmediate(done))
      return new Response("asset")
    })
    vi.stubGlobal("fetch", fetch)
    const start = (useCpu?: boolean) =>
      Effect.scoped(startManagedLlama("f2llm-v2-80m", useCpu)).pipe(
        Effect.map(({ device }) => device),
      )

    fake.log =
      "I llama_prepare_model_devices: using device CUDA0 (NVIDIA RTX)\nI load_tensors: offloaded 9/9 layers to GPU\n"
    expect(yield* start()).toEqual({ device: "cuda", fallbacks: [] })

    fake.log = "I llama_server: initializing ...\n"
    expect(yield* start()).toEqual({
      device: "cpu",
      fallbacks: [{ device: "gpu", reason: "llama-server found no GPU device" }],
    })
    expect(yield* start(true)).toEqual({ device: "cpu", fallbacks: [] })
  }),
)

it.effect("converts the Sparse checkpoint once and serves per-token output in parallel", () =>
  Effect.gen(function* () {
    useFakeWindows()
    const fetch = vi.fn(async (_url: string) => new Response("asset"))
    vi.stubGlobal("fetch", fetch)
    const start = Effect.scoped(startManagedLlama(SPARSE_DOCUMENT_MODEL))
    const { source } = yield* start
    expect(source).toBe(join(modelDirectory(), "opensearch-sparse-doc-v2-mini.safetensors"))
    expect(fake.args.join(" ")).toContain("opensearch-sparse-doc-v2-mini-f32.gguf")
    expect(fake.args.join(" ")).toContain("--pooling none --parallel 4")
    expect(fake.args.join(" ")).toMatch(/--threads [1-9]/)
    vi.stubEnv("LLAMA_ARG_THREADS", "3")
    yield* start
    expect(fake.args).not.toContain("--threads")
    expect(convert).toHaveBeenCalledOnce()
    expect(fetch.mock.calls.filter(([url]) => url.endsWith(".safetensors"))).toHaveLength(1)
  }),
)
