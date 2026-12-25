import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http"
import { join, resolve } from "node:path"
import { text } from "node:stream/consumers"

import {
  Deferred,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Option,
  RcMap,
  Redacted,
  Schema,
} from "effect"

import { ModelLoadError, StoreError } from "../domain/errors.js"
import {
  LeaseReplySchema,
  LeaseRequestSchema,
  ModelServerEndpointSchema,
  ModelServerEntry,
  ModelServerStatusSchema,
  type ModelServerEndpoint,
  type ModelServerStatus,
} from "../domain/model-server.js"
import { ModelServer } from "../domain/ports.js"
import { modelDirectory } from "../lib/model-directory.js"
import { VERSION } from "../version.js"
import { startManagedLlama } from "./managed-llama.js"

const DEFAULT_KEEP_ALIVE_MINUTES = 10

/** Minutes an unused model stays loaded. Zero turns the shared server off. */
export const keepAliveMinutes = () => {
  const minutes = Number.parseFloat(process.env.PIX_KEEP_ALIVE ?? "")
  return minutes >= 0 ? minutes : DEFAULT_KEEP_ALIVE_MINUTES
}

/** Every pix version runs its own server, so an update never talks to an older one. */
const endpointFile = () => join(modelDirectory(), `server-${VERSION}.json`)

const decodeEndpoint = Schema.decodeUnknownSync(Schema.fromJsonString(ModelServerEndpointSchema))
const readEndpoint = Effect.tryPromise(async () =>
  decodeEndpoint(await readFile(endpointFile(), "utf8")),
).pipe(Effect.option)

const LeaseKey = Schema.fromJsonString(LeaseRequestSchema)
const encodeKey = Schema.encodeSync(LeaseKey)
const decodeKey = Schema.decodeUnknownSync(LeaseKey)

const listen = (handle: (request: IncomingMessage, response: ServerResponse) => void) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly url: string; readonly close: () => void }>((resume) => {
      const server = createServer(handle)
      server.listen(0, "127.0.0.1", () => {
        const address = server.address()
        const port = typeof address === "object" ? address?.port : undefined
        resume(
          Effect.succeed({
            url: `http://127.0.0.1:${port}`,
            close: () => {
              server.close()
              server.closeAllConnections()
            },
          }),
        )
      })
    }),
    ({ close }) => Effect.sync(close),
  )

/** Send one request and read the first line. The connection stays open until `close` is called. */
const call = ({ url, token }: ModelServerEndpoint, path: string, body = "") =>
  Effect.tryPromise(
    (signal) =>
      new Promise<{ readonly line: string; readonly close: () => void }>((done, reject) => {
        // fetch() gives up when a response pauses for five minutes. Leases last longer than that.
        const outgoing = request(url + path, {
          method: "POST",
          agent: false,
          headers: { authorization: `Bearer ${token}` },
          signal,
        })
        outgoing.on("error", reject)
        outgoing.on("response", (response) => {
          let received = ""
          response.setEncoding("utf8")
          response.on("error", reject)
          response.on("data", (chunk: string) => {
            received += chunk
            const end = received.indexOf("\n")
            if (end >= 0) done({ line: received.slice(0, end), close: () => outgoing.destroy() })
          })
          response.on("close", () => reject(new Error("The model server closed the connection")))
        })
        outgoing.end(body)
      }),
  )

const decodeStatus = Schema.decodeUnknownEffect(Schema.fromJsonString(ModelServerStatusSchema))

const askServer = (endpoint: ModelServerEndpoint, path: "/status" | "/stop") =>
  Effect.gen(function* () {
    const { line, close } = yield* call(endpoint, path)
    close()
    return yield* decodeStatus(line)
  }).pipe(Effect.timeout("2 seconds"))

const removeEndpoint = (token: string) =>
  Effect.gen(function* () {
    const current = yield* readEndpoint
    if (Option.isSome(current) && current.value.token === token)
      yield* Effect.promise(() => rm(endpointFile(), { force: true }))
  })

/**
 * Create the endpoint file unless a running server owns it. Several pix processes can start a
 * server at the same time, and only one of them may stay.
 */
const claimEndpoint = (endpoint: ModelServerEndpoint) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 20; attempt++) {
      const created = yield* Effect.tryPromise(() =>
        writeFile(endpointFile(), JSON.stringify(endpoint), { mode: 0o600, flag: "wx" }).then(
          () => true,
          (error: NodeJS.ErrnoException) => {
            if (error.code === "EEXIST") return false
            throw error
          },
        ),
      )
      if (created) return true
      const owner = yield* readEndpoint
      if (Option.isSome(owner)) {
        if (yield* Effect.isSuccess(askServer(owner.value, "/status"))) return false
        yield* removeEndpoint(owner.value.token)
      } else {
        // The owner is still writing the file, unless it stays unreadable.
        yield* Effect.sleep("50 millis")
        if (attempt === 10) yield* Effect.promise(() => rm(endpointFile(), { force: true }))
      }
    }
    return false
  })

/**
 * Host llama-server processes for all pix processes of the user. A model stays loaded while a
 * client holds its connection open and for the keep-alive time afterwards. Returns once no model is
 * left or a client asks it to stop.
 */
const serveModels = Effect.gen(function* () {
  const token = randomUUID()
  const clients = new Map<string, number>()
  const stop = yield* Deferred.make<void>()
  const run = yield* FiberSet.makeRuntime<never>()
  const models = yield* RcMap.make({
    lookup: (key: string) => {
      const { model, useCpu } = decodeKey(key)
      return startManagedLlama(model, useCpu)
    },
    idleTimeToLive: Duration.minutes(keepAliveMinutes()),
  })
  const load = (key: string) =>
    RcMap.get(models, key).pipe(Effect.tapError(() => RcMap.invalidate(models, key)))
  const lease = (key: string, response: ServerResponse) =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() => clients.set(key, (clients.get(key) ?? 0) + 1)),
        () => Effect.sync(() => clients.set(key, (clients.get(key) ?? 1) - 1)),
      )
      let llama = yield* load(key)
      if (!llama.isRunning()) {
        yield* RcMap.invalidate(models, key)
        llama = yield* load(key)
      }
      const { url, apiKey, device, source } = llama
      const reply = { url, apiKey: Redacted.value(apiKey), device, source }
      response.write(`${JSON.stringify(reply)}\n`)
      return yield* Effect.never
    }).pipe(
      Effect.catch(({ message }) =>
        Effect.sync(() => response.end(`${JSON.stringify({ error: message })}\n`)),
      ),
      Effect.raceFirst(
        Effect.callback<void>((resume) => {
          response.once("close", () => resume(Effect.void))
        }),
      ),
      Effect.scoped,
    )
  const status = Effect.map(RcMap.keys(models), (keys): ModelServerStatus => ({
    pid: process.pid,
    models: Array.from(keys, (key) => ({ ...decodeKey(key), clients: clients.get(key) ?? 0 })),
  }))
  const handle = (request: IncomingMessage, response: ServerResponse) =>
    Effect.gen(function* () {
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(401).end()
      } else if (request.url === "/lease") {
        const key = yield* Effect.tryPromise(async () => encodeKey(decodeKey(await text(request))))
        yield* lease(key, response)
      } else {
        const body = JSON.stringify(yield* status)
        if (request.url === "/stop") {
          response.once("finish", () => run(Deferred.succeed(stop, undefined)))
        }
        response.end(`${body}\n`)
      }
    }).pipe(Effect.catch(() => Effect.sync(() => response.writeHead(400).end())))

  const { url } = yield* listen((request, response) => {
    run(handle(request, response))
  })
  yield* Effect.tryPromise(() => mkdir(modelDirectory(), { recursive: true }))
  if (!(yield* claimEndpoint({ url, token }))) return
  yield* Effect.addFinalizer(() => removeEndpoint(token))

  const unused = Effect.gen(function* () {
    // Two empty checks in a row leave the first client enough time to connect.
    for (let empty = 0; empty < 2;) {
      yield* Effect.sleep("10 seconds")
      empty = [...(yield* RcMap.keys(models))].length === 0 ? empty + 1 : 0
    }
  })
  yield* Effect.raceFirst(unused, Deferred.await(stop))
}).pipe(
  Effect.scoped,
  Effect.mapError(
    ({ cause }) =>
      new StoreError({ message: `Could not write ${endpointFile()}: ${String(cause)}`, cause }),
  ),
)

const spawnServer = (entry: string) =>
  Effect.tryPromise(async () => {
    const directory = resolve(modelDirectory())
    await mkdir(directory, { recursive: true })
    const child = spawn(process.execPath, [entry, "server", "run"], {
      // A project directory would stay locked on Windows while the server runs.
      cwd: directory,
      env: { ...process.env, PIX_MODEL_DIR: directory },
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    })
    let failed = false
    child.once("error", () => (failed = true))
    // Code 0 means that another process started a server first.
    child.once("exit", (code) => (failed = code !== 0))
    child.unref()
    return { hasFailed: () => failed }
  })

const decodeReply = Schema.decodeUnknownEffect(Schema.fromJsonString(LeaseReplySchema))

/** Lease a model for the caller's scope. Returns nothing when no server can be reached or started. */
const leaseModel = (entry: string, model: string, useCpu: boolean) =>
  Effect.gen(function* () {
    let server: { readonly hasFailed: () => boolean } | undefined
    let deadToken: string | undefined
    for (let attempt = 0; attempt < 200; attempt++) {
      const endpoint = yield* readEndpoint
      if (Option.isSome(endpoint) && endpoint.value.token !== deadToken) {
        // A lease waits for downloads, so only the status shows in time that nobody answers.
        const answer = yield* askServer(endpoint.value, "/status").pipe(
          Effect.andThen(call(endpoint.value, "/lease", encodeKey({ model, useCpu }))),
          Effect.tap(({ close }) => Effect.addFinalizer(() => Effect.sync(close))),
          Effect.flatMap(({ line }) => decodeReply(line)),
          Effect.option,
        )
        if (Option.isSome(answer)) return answer.value
        deadToken = endpoint.value.token
      }
      server ??= yield* spawnServer(entry)
      if (server.hasFailed()) return undefined
      yield* Effect.sleep("50 millis")
    }
    return undefined
  }).pipe(Effect.catchTag("UnknownError", () => Effect.undefined))

/**
 * Provide a llama-server for the caller's scope. The pix executable shares one per model through a
 * background process. Otherwise, or if that process cannot run, the caller starts its own.
 */
export const acquireLlama = (model: string, useCpu = false) =>
  Effect.gen(function* () {
    const entry = yield* ModelServerEntry
    const reply =
      entry && keepAliveMinutes() > 0 ? yield* leaseModel(entry, model, useCpu) : undefined
    if (!reply) return yield* startManagedLlama(model, useCpu)
    if ("error" in reply) return yield* new ModelLoadError({ model, message: reply.error })
    return { ...reply, apiKey: Redacted.make(reply.apiKey) }
  })

/** Ask the running server for its state, optionally stopping it. Returns nothing without a server. */
const controlModelServer = (path: "/status" | "/stop") =>
  Effect.gen(function* () {
    return yield* askServer(yield* Effect.fromOption(yield* readEndpoint), path)
  }).pipe(Effect.option, Effect.map(Option.getOrNull))

/** Control and host the shared model server. */
export const ModelServerLive = Layer.succeed(ModelServer, {
  status: controlModelServer("/status"),
  stop: controlModelServer("/stop"),
  run: serveModels,
})
