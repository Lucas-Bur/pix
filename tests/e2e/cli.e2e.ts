import type { ChildProcessByStdio } from "node:child_process"
import { once } from "node:events"
import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type { Readable, Writable } from "node:stream"
import { setTimeout } from "node:timers/promises"

import { describe, expect, it } from "@effect/vitest"

import { makePdf } from "../test-utils/pdf.js"
import { openFixture } from "./pix.js"

it("indexes a project, finds an edited file, and rebuilds after a reset", async () => {
  const { root, json, query } = await openFixture("ts-docs")

  expect(await json("init")).toMatchObject({ success: true, created: true })
  expect(await json("init")).toMatchObject({ success: true, created: false })
  await json("parser", "add", "typescript")
  expect(await json("index")).toMatchObject({
    refresh: "full",
    files: 3,
    chunks: 3,
    processedFiles: 3,
    reusedFiles: 0,
    cacheHits: 0,
    diagnostics: [],
  })
  expect(await json("status")).toMatchObject({
    files: 3,
    chunks: 3,
    model: "f2llm-v2-80m",
    validationErrors: [],
  })

  const found = await query("retry a failed request with growing pauses")
  expect(found).toMatchObject({ root, indexRefresh: { kind: "none", reusedFiles: 3 } })
  expect(found.validationErrors).toBeUndefined()
  expect(found.results[0]).toMatchObject({
    rank: 1,
    file: "src/retry.ts",
    startLine: 1,
    endLine: 19,
    text: expect.stringContaining("retryWithBackoff"),
  })
  const log = await readFile(join(root, ".pix/logs/events.jsonl"), "utf8")
  expect(log).toContain("src/retry.ts:1-19")
  expect(log).not.toContain("retryWithBackoff(")
  expect((await query("how to roll back a release")).results[0]).toMatchObject({
    file: "docs/deployment.md",
    startLine: 1,
    endLine: 7,
  })

  await appendFile(
    join(root, "docs/deployment.md"),
    "\n## Rotate the signing certificate\n\nRequest a new certificate and upload it to the vault.\n",
  )
  const edited = await query("rotate the signing certificate")
  expect(edited.indexRefresh).toMatchObject({
    kind: "incremental",
    processedFiles: 1,
    reusedFiles: 2,
  })
  expect(edited.validationErrors).toBeUndefined()
  expect(edited.results[0]).toMatchObject({
    file: "docs/deployment.md",
    startLine: 1,
    endLine: 11,
    text: expect.stringContaining("upload it to the vault"),
  })

  expect(await json("reset")).toMatchObject({
    status: "ok",
    deletedChunks: true,
    deletedVectors: true,
  })
  expect(await json("status")).toMatchObject({ files: 0, chunks: 0 })
  expect(await json("index")).toMatchObject({
    refresh: "full",
    files: 3,
    chunks: 3,
    // A chunk and the start of each file.
    cacheHits: 6,
    cacheMisses: 0,
  })
})

it("keeps the event log readable while several processes shorten it", async () => {
  const { root, json } = await openFixture("ts-docs")
  await json("init")
  const file = join(root, ".pix/logs/events.jsonl")
  await mkdir(join(root, ".pix/logs"), { recursive: true })
  const line = `${JSON.stringify({ timestamp: "2026-12-01T00:00:00.000Z", message: "old" })}\n`
  await writeFile(file, line.repeat(Math.floor(1024 ** 2 / line.length)))

  await Promise.all(Array.from({ length: 12 }, () => json("status")))

  const log = await readFile(file, "utf8")
  expect(log.length).toBeLessThan(600_000)
  const entries = log
    .trimEnd()
    .split("\n")
    .map((entry): unknown => JSON.parse(entry))
  expect(entries.at(-1)).toMatchObject({ timestamp: expect.not.stringContaining("2026-12-01") })
  expect(await readdir(join(root, ".pix/logs"))).toEqual(["events.jsonl"])
})

it("searches Go, YAML, German text, and a file with a very long word", async () => {
  const { json, query } = await openFixture("mixed")

  await json("init")
  await json("parser", "add", "go")
  expect(await json("index")).toMatchObject({
    refresh: "full",
    files: 4,
    chunks: 5,
    diagnostics: expect.arrayContaining([
      expect.objectContaining({
        kind: "skipped-chunk",
        file: "data/export.txt",
        startLine: 4,
        endLine: 4,
      }),
    ]),
  })
  expect(await json("status")).toMatchObject({ files: 4, chunks: 5, validationErrors: [] })

  for (const [text, file, startLine, endLine] of [
    ["HTTP port environment variable", "cmd/main.go", 1, 18],
    ["health check interval", "config/service.yaml", 1, 6],
    ["Rückläufer", "docs/abrechnung.md", 1, 8],
    // The text around the long word stays searchable.
    ["when are old exports archived", "data/export.txt", 6, 6],
  ] as const) {
    const { results, validationErrors } = await query(text)
    expect(validationErrors).toBeUndefined()
    expect(results[0], text).toMatchObject({ file, startLine, endLine })
  }

  // No file contains this word, which is also a property of every JavaScript object.
  expect((await query("constructor")).validationErrors).toBeUndefined()
})

it("splits files again after their parser was installed", async () => {
  const { json, query } = await openFixture("ts-docs")

  expect(await json("index")).toMatchObject({
    missingParsers: [{ parser: "typescript", files: 2 }],
  })
  expect(await json("parser", "add", "typescript")).toMatchObject({ added: ["typescript"] })

  const { indexRefresh } = await query("retry a failed request with growing pauses")
  expect(indexRefresh).toMatchObject({ kind: "incremental", processedFiles: 2, reusedFiles: 1 })
  expect(await json("index")).toMatchObject({ refresh: "none", diagnostics: [] })
})

it("finds the page of a PDF after its parser was installed", async () => {
  const { root, json, query, startMcp } = await openFixture("ts-docs")
  const pages = [
    ["Installation", "Mount the pump on a level floor."],
    ["Maintenance", "Replace the gasket every winter."],
  ]
  await writeFile(join(root, "docs/pump.pdf"), makePdf(pages))

  expect(await json("index")).toMatchObject({
    files: 3,
    missingParsers: expect.arrayContaining([{ parser: "pdf", files: 1 }]),
  })
  expect(await json("parser", "add", "pdf")).toMatchObject({ added: ["pdf"] })

  const { indexRefresh, results } = await query("when does the gasket need to be replaced")
  expect(indexRefresh).toMatchObject({ kind: "incremental", processedFiles: 1, reusedFiles: 3 })
  expect(results[0]).toMatchObject({
    file: "docs/pump.pdf",
    page: 2,
    text: expect.stringContaining("every winter"),
  })

  const { send, receive, close } = startMcp()
  send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "pix-e2e", version: "1.0.0" },
    },
  })
  await receive()
  send({ method: "notifications/initialized" })
  const search = { query: "when does the gasket need to be replaced", includeText: true }
  send({ id: 2, method: "tools/call", params: { name: "query", arguments: search } })
  expect(await receive()).toHaveProperty(
    "result.structuredContent.results.0",
    expect.objectContaining({
      file: "docs/pump.pdf",
      page: 2,
      startLine: expect.any(Number),
      text: expect.stringContaining("every winter"),
    }),
  )
  expect(await close()).toBe(0)
})

it("checks a project without changing it and fails for a damaged index", async () => {
  const { root, json, run } = await openFixture("ts-docs")
  const directory = join(root, "..")
  const filesBefore = await readdir(directory, { recursive: true })

  expect(await json("doctor")).toMatchObject({
    ok: true,
    root,
    checks: expect.arrayContaining([
      expect.objectContaining({ id: "runtime", state: "ok" }),
      expect.objectContaining({ id: "index", state: "ok" }),
      expect.objectContaining({ id: "parsers", next: "pix parser add typescript" }),
      expect.objectContaining({ id: "sparse-model", state: "ok" }),
    ]),
  })
  expect(await readdir(directory, { recursive: true })).toEqual(filesBefore)

  await json("index")
  await writeFile(join(root, ".pix/index.db"), "no database ".repeat(100))
  const { exitCode, stdout } = await run("doctor")
  expect(exitCode).toBe(1)
  expect(JSON.parse(stdout)).toMatchObject({
    ok: false,
    checks: expect.arrayContaining([expect.objectContaining({ id: "index", state: "problem" })]),
  })
})

it("logs a search of other projects once", async () => {
  const { root, json, readQueryLog } = await openFixture("ts-docs")

  await json("query", "how to roll back a release", "--root", ".")

  // The search runs in a pix process of its own, which must not log it again.
  expect(await readQueryLog()).toEqual([
    expect.objectContaining({
      client: "cli",
      request: { query: "how to roll back a release", roots: ["."] },
      results: expect.arrayContaining([expect.objectContaining({ root })]),
    }),
  ])
})

// The fake clipboard tools are shell scripts.
it.skipIf(process.platform === "win32")(
  "prints a large result completely when it cannot be copied",
  async () => {
    const { root, run } = await openFixture("ts-docs")
    const lines = Array.from({ length: 6_000 }, (_, i) => `Step ${i} of the pump maintenance plan.`)
    await writeFile(join(root, "docs/pump.md"), lines.join("\n"))

    const { exitCode, stdout } = await run(
      "query",
      "pump maintenance",
      "--copy",
      "--only-path",
      "docs/pump.md",
      "--context-lines",
      "6000",
    )

    expect(exitCode).toBe(1)
    expect(JSON.parse(stdout)).toMatchObject({
      error: true,
      code: "CLIPBOARD_ERROR",
      results: [{ file: "docs/pump.md" }],
    })
  },
)

it("reports invalid arguments as JSON", async () => {
  const { run } = await openFixture("ts-docs")

  const { exitCode, stdout } = await run("index", "--batch-size", "0")

  expect(exitCode).toBe(1)
  expect(JSON.parse(stdout)).toMatchObject({ error: true, code: "INVALID_ARGUMENTS" })
})

it("serves the query tool over MCP and ends with its input", async () => {
  const { root, startMcp } = await openFixture("ts-docs")
  const { send, receive, close } = startMcp()

  send({
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "pix-e2e", version: "1.0.0" },
    },
  })
  expect(await receive()).toMatchObject({ id: 1, result: { serverInfo: { name: "pix" } } })
  send({ method: "notifications/initialized" })
  send({ id: 2, method: "tools/list" })
  expect(await receive()).toMatchObject({
    id: 2,
    result: { tools: expect.arrayContaining([expect.objectContaining({ name: "query" })]) },
  })
  send({
    id: 3,
    method: "tools/call",
    params: { name: "query", arguments: { query: "where are expired sessions removed" } },
  })
  const response = await receive()
  expect(response).toMatchObject({ id: 3, result: { structuredContent: { root } } })
  expect(response).toHaveProperty(
    "result.structuredContent.results.0",
    expect.objectContaining({ file: "src/session-store.ts", startLine: 1, endLine: 25 }),
  )

  expect(await close()).toBe(0)
})

/**
 * Metadata of a stateless request. One protocol version is enough here, because the output is stuck
 * below the protocol.
 */
const metadata = {
  _meta: {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "pix-e2e", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": {},
  },
}

/** Requests whose responses do not fit into the output queue of the server. */
const REQUEST_IDS = Array.from({ length: 20 }, (_, i) => i + 1)

/** Start `pix mcp` and request responses of about 2 MB each, which have to wait for a reader. */
const requestLargeResponses = async () => {
  const { root, cache, startMcp } = await openFixture("ts-docs")
  await mkdir(join(root, ".pix"))
  const projects = join(cache, "pix/projects")
  await mkdir(projects, { recursive: true })
  for (const i of Array.from({ length: 100 }).keys()) {
    const project = { root, name: `${i}`.padEnd(10_000, "x"), repository: null, worktree: false }
    await writeFile(join(projects, `${i}.json`), JSON.stringify(project))
  }

  const { child, send } = startMcp()
  for (const id of REQUEST_IDS)
    send({
      id,
      method: "tools/call",
      params: { name: "project_list", arguments: {}, ...metadata },
    })
  // Without a `data` listener, Node takes only the first bytes. Then all responses get ready.
  await once(child.stdout, "readable")
  await setTimeout(1_000)
  return child
}

describe("pix mcp with a client that leaves output unread", () => {
  it.each<[string, (child: ChildProcessByStdio<Writable, Readable, null>) => void]>([
    ["closes stdin", (child) => child.stdin.end()],
    ["closes the reading end", (child) => child.stdout.destroy()],
    ["sends SIGTERM", (child) => child.kill("SIGTERM")],
    ["sends SIGINT", (child) => child.kill("SIGINT")],
  ])("ends when the client %s", async (_name, leave) => {
    const child = await requestLargeResponses()
    const exit = once(child, "exit", { signal: AbortSignal.timeout(20_000) })
    leave(child)
    await exit
  })

  it("sends every response to a slow client that has closed stdin", async () => {
    const child = await requestLargeResponses()
    child.stdin.end()
    let output = ""
    for await (const chunk of child.stdout.setEncoding("utf8")) {
      output += chunk
      await setTimeout(5)
    }
    const received = output
      .trimEnd()
      .split("\n")
      .map((line): unknown => JSON.parse(line))
    expect(received).toHaveLength(REQUEST_IDS.length)
    expect(received).toEqual(
      expect.arrayContaining(REQUEST_IDS.map((id) => expect.objectContaining({ id }))),
    )
  })
})
