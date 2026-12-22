import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"

import { expect, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Redacted, Scope } from "effect"
import { TestClock } from "effect/testing"
import { afterEach, beforeEach, vi } from "vitest"

import { ModelLoadError } from "../domain/errors.js"
import { ModelServerEntry } from "../domain/model-server.js"
import { ModelServer } from "../domain/ports.js"
import { VERSION } from "../version.js"
import { acquireLlama, ModelServerLive } from "./model-server.js"

const llama = vi.hoisted(() => ({ started: 0, running: 0, crashed: false, error: "" }))

vi.mock("./managed-llama.js", () => ({
  startManagedLlama: (model: string) =>
    Effect.gen(function* () {
      if (llama.error) return yield* new ModelLoadError({ model, message: llama.error })
      const id = ++llama.started
      yield* Effect.acquireRelease(
        Effect.sync(() => llama.running++),
        () => Effect.sync(() => llama.running--),
      )
      return {
        url: `http://127.0.0.1:${id}`,
        apiKey: Redacted.make(`key-${id}`),
        device: { device: "cuda", fallbacks: [] },
        source: "model.gguf",
        isRunning: () => !(llama.crashed && id === 1),
      }
    }),
}))

let directory = ""
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "pix-model-server-"))
  vi.stubEnv("PIX_MODEL_DIR", directory)
  Object.assign(llama, { started: 0, running: 0, crashed: false, error: "" })
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

const { status, stop, run } = Effect.runSync(
  Effect.scoped(Effect.provide(ModelServer, ModelServerLive)),
)

/** Wait in real time, because sockets and files do not follow the test clock. */
const until = (condition: Effect.Effect<boolean>) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (yield* condition) return
      yield* Effect.promise(() => delay(10))
    }
    throw new Error("Timed out")
  })
const clients = Effect.map(status, (current) => current?.models[0]?.clients)
const startServer = Effect.gen(function* () {
  const server = yield* Effect.forkChild(run)
  yield* until(Effect.map(status, (current) => current !== null))
  return server
})
/** A script that does not exist, so a client can only reach the server of the test. */
const asExecutable = Effect.provideService(ModelServerEntry, join(tmpdir(), "missing-pix.mjs"))

it.effect("shares one model between clients and unloads it after the keep-alive time", () =>
  Effect.gen(function* () {
    const server = yield* startServer
    const first = yield* Scope.make()
    const second = yield* Scope.make()
    const lease = acquireLlama("f2llm-v2-80m").pipe(asExecutable)
    const a = yield* Scope.provide(lease, first)
    const b = yield* Scope.provide(lease, second)
    expect(Redacted.value(a.apiKey)).toBe("key-1")
    expect([a.url, a.device, a.source]).toEqual([b.url, b.device, b.source])
    expect(llama.started).toBe(1)
    expect(yield* clients).toBe(2)

    yield* Scope.close(first, Exit.void)
    yield* until(Effect.map(clients, (count) => count === 1))
    yield* TestClock.adjust("1 hour")
    expect(llama.running).toBe(1)

    yield* Scope.close(second, Exit.void)
    yield* until(Effect.map(clients, (count) => count === 0))
    yield* TestClock.adjust("9 minutes")
    expect(llama.running).toBe(1)
    yield* TestClock.adjust("2 minutes")
    expect(llama.running).toBe(0)
    yield* Fiber.join(server)
    expect(yield* status).toBeNull()
  }),
)

it.effect("replaces a model whose llama-server has exited", () =>
  Effect.gen(function* () {
    yield* startServer
    const lease = Effect.scoped(acquireLlama("f2llm-v2-80m")).pipe(asExecutable)
    expect((yield* lease).url).toBe("http://127.0.0.1:1")
    llama.crashed = true
    expect((yield* lease).url).toBe("http://127.0.0.1:2")
  }),
)

it.effect("passes a load failure on and tries again for the next client", () =>
  Effect.gen(function* () {
    yield* startServer
    const lease = Effect.scoped(acquireLlama("f2llm-v2-80m")).pipe(asExecutable)
    llama.error = "download failed"
    expect((yield* Effect.flip(lease)).message).toBe("download failed")
    llama.error = ""
    expect((yield* lease).url).toBe("http://127.0.0.1:1")
  }),
)

it.effect("keeps a single server, rejects a wrong token and stops on request", () =>
  Effect.gen(function* () {
    const server = yield* startServer
    const file = join(directory, `server-${VERSION}.json`)
    const published = yield* Effect.promise(() => readFile(file, "utf8"))
    yield* run
    expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe(published)

    const { url } = JSON.parse(published) as { url: string }
    const response = yield* Effect.promise(() =>
      fetch(`${url}/stop`, { method: "POST", headers: { authorization: "Bearer guess" } }),
    )
    expect(response.status).toBe(401)
    expect((yield* stop)?.pid).toBe(process.pid)
    yield* Fiber.join(server)
  }),
)

it.effect("takes over the file of a server that is gone", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() =>
      writeFile(
        join(directory, `server-${VERSION}.json`),
        JSON.stringify({ url: "http://127.0.0.1:1", token: "old" }),
      ),
    )
    yield* startServer
    expect(yield* status).toMatchObject({ pid: process.pid, models: [] })
  }),
)

it.live("starts its own llama-server when the shared one is off or cannot run", () =>
  Effect.gen(function* () {
    const lease = Effect.scoped(acquireLlama("f2llm-v2-80m"))
    yield* lease
    yield* lease.pipe(asExecutable)
    vi.stubEnv("PIX_KEEP_ALIVE", "0")
    yield* lease.pipe(asExecutable)
    expect([llama.started, llama.running]).toEqual([3, 0])
  }),
)

it.live("does not wait for a server that accepts connections but never answers", () =>
  Effect.gen(function* () {
    const silent = createServer(() => {})
    yield* Effect.promise(() => new Promise<void>((done) => silent.listen(0, "127.0.0.1", done)))
    const { port } = silent.address() as AddressInfo
    yield* Effect.promise(() =>
      writeFile(
        join(directory, `server-${VERSION}.json`),
        JSON.stringify({ url: `http://127.0.0.1:${port}`, token: "old" }),
      ),
    )
    const lease = yield* Effect.scoped(acquireLlama("f2llm-v2-80m")).pipe(
      asExecutable,
      Effect.timeout("8 seconds"),
      Effect.ensuring(Effect.sync(() => silent.closeAllConnections())),
      Effect.ensuring(Effect.sync(() => silent.close())),
    )
    expect(lease.url).toBe("http://127.0.0.1:1")
  }),
)

it.live("starts its own llama-server when the model directory cannot be created", () =>
  Effect.gen(function* () {
    const file = join(directory, "file")
    yield* Effect.promise(() => writeFile(file, ""))
    vi.stubEnv("PIX_MODEL_DIR", join(file, "models"))
    yield* Effect.scoped(acquireLlama("f2llm-v2-80m")).pipe(asExecutable)
    expect(llama.started).toBe(1)
  }),
)

// Windows and root ignore the permission bits of a directory.
it.live.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "reports a model directory it cannot write to instead of acting as if a server runs",
  () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => chmod(directory, 0o500))
      expect(yield* Effect.isFailure(run)).toBe(true)
    }).pipe(Effect.ensuring(Effect.promise(() => chmod(directory, 0o700)))),
)

it.effect("keeps a model loaded when the keep-alive time is unlimited", () =>
  Effect.gen(function* () {
    vi.stubEnv("PIX_KEEP_ALIVE", "Infinity")
    yield* startServer
    yield* Effect.scoped(acquireLlama("f2llm-v2-80m")).pipe(asExecutable)
    yield* until(Effect.map(clients, (count) => count === 0))
    yield* TestClock.adjust("30 days")
    expect(llama.running).toBe(1)
  }),
)
