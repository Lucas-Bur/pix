import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "@effect/vitest"
import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Ref,
  Schema,
  Sink,
  Stream,
} from "effect"
import * as McpClient from "effect/ai/McpClient"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpSchema from "effect/ai/McpSchema"
import * as McpServer from "effect/ai/McpServer"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpRouter from "effect/http/HttpRouter"
import * as Stdio from "effect/Stdio"
import { vi } from "vitest"

import { indexFixtures, indexSeed } from "../../tests/test-utils/command.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { IndexProject } from "../application/index-project.js"
import { QueryProject } from "../application/query-project.js"
import { ConfigValidationError } from "../domain/errors.js"
import type { ParserName } from "../domain/parsers.js"
import {
  ParserStore,
  ProjectRegistry,
  ProjectSearch,
  QueryAliasStore,
  QueryLog,
} from "../domain/ports.js"
import { McpLayer } from "../layers/mcp-layer.js"
import { pixMcpTools, pixMcpStdioLayer } from "./server.js"

const defaultApplicationLayer = testLayer({
  contents: {
    ...indexFixtures,
    ".pix/aliases.json": JSON.stringify({
      docs: { query: "test", options: { top: 1, noContent: false } },
    }),
  },
  indexSeed,
})

const makeTestClient = <E>(
  applicationLayer: Layer.Layer<
    IndexProject | QueryProject | QueryAliasStore | ProjectRegistry | ProjectSearch | QueryLog,
    E
  >,
  searchLayer: Layer.Layer<IndexProject | QueryProject | ProjectSearch, unknown> = applicationLayer,
) =>
  Effect.gen(function* () {
    const serverLayer = McpServer.layerHttp({
      name: "pix",
      version: "test",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      registrations: pixMcpTools(searchLayer),
    }).pipe(Layer.provide(applicationLayer))
    const { dispose, handler } = HttpRouter.toWebHandler(serverLayer, { disableLogger: true })
    yield* Effect.addFinalizer(() => Effect.promise(dispose))

    const fetchInProcess: typeof fetch = (input, init) => handler(new Request(input, init))
    const clientLayer = McpClient.layerHttp({
      name: "pix-test",
      version: "1.0.0",
      url: "http://localhost/mcp",
      protocol: McpProtocol.v2026_07_28,
    }).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchInProcess)),
    )
    const client = Context.get(yield* Layer.build(clientLayer), McpClient.McpClient)
    const tools = yield* client.listTools()
    return {
      tools,
      callTool: ({ name, arguments: args }: typeof McpSchema.CallTool.payloadSchema.Type) => {
        const tool = tools.find((tool) => tool.name === name)
        if (tool === undefined) return Effect.die(new Error(`Missing MCP tool: ${name}`))
        return client.callTool({ tool, arguments: args })
      },
    }
  })

it.effect("the MCP server exposes the shared query tool through stateless discovery", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    expect(client.tools.map((tool) => tool.name)).toEqual(["query", "project_list"])
  }),
)

it.effect("the MCP query tool publishes guidance and parameter descriptions", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const queryTool = client.tools.find((tool) => tool.name === "query")

    expect(queryTool?.description).toContain("related to a concept")
    expect(queryTool?.annotations).toMatchObject({
      title: "Semantic Repository Discovery",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    })
    expect(queryTool?.inputSchema).toMatchObject({ additionalProperties: false })
    expect(queryTool?.inputSchema).toHaveProperty(
      "properties.query.anyOf.0.description",
      expect.stringContaining("keywords as they may appear in the code"),
    )
    expect(queryTool?.inputSchema).toHaveProperty(
      "properties.includeText.anyOf.0.description",
      expect.stringContaining("source text"),
    )
  }),
)

it.effect("the MCP query tool returns locations, and the source text on request", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const search = (args: Record<string, unknown>) =>
      Effect.map(
        client.callTool({ name: "query", arguments: { query: "test", top: 1, ...args } }),
        ({ structuredContent }) => structuredContent,
      )
    expect(yield* search({})).toEqual({
      root: process.cwd(),
      indexRefresh: expect.objectContaining({ kind: "none" }),
      results: [
        {
          rank: 1,
          score: expect.any(Number),
          file: expect.any(String),
          startLine: expect.any(Number),
          endLine: expect.any(Number),
        },
      ],
    })
    expect(yield* search({ includeText: true })).toMatchObject({
      results: [{ text: expect.any(String) }],
    })
  }),
)

it.effect("the MCP server lists projects and searches several of them", () => {
  const project = { root: "/notes", name: "notes", repository: null, worktree: false }
  const applicationLayer = testLayer({
    projectRegistryLayer: Layer.mock(ProjectRegistry, {
      list: Effect.succeed([project]),
      resolve: () => Effect.succeed([{ root: project.root, directory: "" }]),
    }),
    projectSearchLayer: Layer.succeed(ProjectSearch, {
      search: (root) =>
        Effect.succeed({
          root,
          dense: { model: "test", identity: "test" },
          indexRefresh: {
            kind: "none",
            processedFiles: 0,
            reusedFiles: 0,
            cacheHits: 0,
            cacheMisses: 0,
          },
          results: [
            {
              rank: 1,
              score: 0.5,
              channels: { dense: 0.5 },
              pathWeight: 1,
              file: "a.md",
              startLine: 1,
              endLine: 1,
              text: null,
              contextBefore: null,
              contextAfter: null,
            },
          ],
          validationErrors: [],
          warnings: [],
        }),
    }),
  })
  return Effect.gen(function* () {
    const client = yield* makeTestClient(applicationLayer)
    const listed = yield* client.callTool({ name: "project_list", arguments: {} })
    expect(listed.structuredContent).toEqual({ projects: [project] })
    const { structuredContent } = yield* client.callTool({
      name: "query",
      arguments: { query: "test", roots: ["notes"] },
    })
    expect(structuredContent).toMatchObject({ results: [{ root: "/notes", file: "a.md" }] })
    expect(JSON.stringify(structuredContent)).not.toContain("channels")
    expect(JSON.stringify(structuredContent)).not.toContain("pathWeight")
  })
})

it.effect("the MCP query tool reports invalid shared request parameters", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({
      name: "query",
      arguments: { query: 1 },
    })

    expect(response.isError).toBe(true)
    expect(response.content).toEqual([
      expect.objectContaining({
        type: "text",
        text: expect.stringMatching(/query/),
      }),
    ])
  }),
)

it.effect("the MCP server starts with an invalid config and recovers once it is repaired", () =>
  Effect.gen(function* () {
    let valid = false
    const invalid = new ConfigValidationError({ message: "Unknown GGUF preset", errors: [] })
    const client = yield* makeTestClient(
      defaultApplicationLayer,
      Layer.unwrap(
        Effect.suspend(() =>
          valid ? Effect.succeed(defaultApplicationLayer) : Effect.fail(invalid),
        ),
      ),
    )
    const search = client.callTool({ name: "query", arguments: { query: "test", top: 1 } })
    const failed = yield* search
    expect(failed.isError).toBe(true)
    expect(JSON.stringify(failed.content)).toContain("Unknown GGUF preset")

    valid = true
    expect((yield* search).structuredContent).toMatchObject({ results: [{ rank: 1 }] })
  }),
)

it.effect("the MCP query tool rejects unknown parameters instead of ignoring them", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({ name: "query", arguments: { query: "a", limit: 3 } })
    expect(response.isError).toBe(true)
    expect(response.content).toEqual([
      expect.objectContaining({
        text: expect.stringMatching(
          /Accepted arguments: query, alias, roots, top, ignorePath, onlyPath, includeText\..*limit/su,
        ),
      }),
    ])
  }),
)

it.effect("the MCP query tool returns the message of a failure as plain text", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({
      name: "query",
      arguments: { query: "test", alias: "doc" },
    })
    expect(response.isError).toBe(true)
    expect(response.content).toEqual([
      expect.objectContaining({ text: 'Alias "doc" not found. Saved aliases: docs.' }),
    ])
  }),
)

it.effect("the MCP server logs what an agent asked and got, without source text", () => {
  const entries: object[] = []
  const applicationLayer = testLayer({
    contents: indexFixtures,
    indexSeed,
    queryLogLayer: Layer.succeed(QueryLog, {
      append: (entry) => Effect.sync(() => void entries.push(entry)),
    }),
  })
  return Effect.gen(function* () {
    const client = yield* makeTestClient(applicationLayer)
    const search = (args: Record<string, unknown>) =>
      client.callTool({ name: "query", arguments: args })
    yield* search({ query: "test", top: 1, includeText: true })
    yield* search({ query: "test", alias: "unknown" })

    expect(entries).toEqual([
      expect.objectContaining({
        client: "mcp",
        project: process.cwd(),
        request: { query: "test", top: 1, includeText: true },
        durationMs: expect.any(Number),
        results: [
          expect.objectContaining({
            rank: 1,
            score: expect.any(Number),
            channels: expect.any(Object),
          }),
        ],
      }),
      expect.objectContaining({
        request: { query: "test", alias: "unknown" },
        error: expect.stringContaining('Alias "unknown" not found'),
      }),
    ])
    expect(entries[0]).not.toHaveProperty("results.0.text")
  })
})

it.effect("the MCP query tool limits the source text and says what it left out", () => {
  const applicationLayer = testLayer({
    contents: {
      ".pix/aliases.json": JSON.stringify({ short: { options: { maxCharacters: 10_000 } } }),
    },
    projectRegistryLayer: Layer.mock(ProjectRegistry, {
      resolve: () => Effect.succeed([{ root: "/notes", directory: "" }]),
    }),
    projectSearchLayer: Layer.succeed(ProjectSearch, {
      search: (root, { noContent }) =>
        Effect.succeed({
          root,
          dense: { model: "test", identity: "test" },
          indexRefresh: {
            kind: "none",
            processedFiles: 0,
            reusedFiles: 0,
            cacheHits: 0,
            cacheMisses: 0,
          },
          results: [1, 2, 3, 4].map((rank) => ({
            rank,
            score: 1 / rank,
            channels: { dense: 1 / rank },
            pathWeight: 1,
            file: `${rank}.md`,
            startLine: 1,
            endLine: 1,
            text: noContent ? null : "x".repeat(9_000),
            contextBefore: null,
            contextAfter: null,
          })),
          validationErrors: [],
          warnings: [],
        }),
    }),
  })
  return Effect.gen(function* () {
    const client = yield* makeTestClient(applicationLayer)
    const search = (args: Record<string, unknown>) =>
      Effect.map(
        client.callTool({
          name: "query",
          arguments: { query: "test", roots: ["notes"], top: 4, ...args },
        }),
        ({ structuredContent }) => structuredContent,
      )
    const limited = yield* search({ includeText: true })
    expect(limited).toMatchObject({
      results: [
        { file: "1.md" },
        { file: "2.md" },
        { text: expect.stringMatching(/ \[\.\.\.\]$/u) },
      ],
      warnings: [{ _tag: "TextTruncated", maxCharacters: 20_000, omittedResults: 1 }],
    })
    expect(yield* search({ includeText: true, alias: "short" })).toMatchObject({
      warnings: [{ _tag: "TextTruncated", maxCharacters: 10_000, omittedResults: 2 }],
    })
    const locations = yield* search({})
    expect(locations).toMatchObject({ results: [{}, {}, {}, { file: "4.md" }] })
    expect(locations).not.toHaveProperty("warnings")
  })
})

it.effect("the MCP query tool applies a saved alias and names the known ones otherwise", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const search = (args: Record<string, unknown>) =>
      client.callTool({ name: "query", arguments: args })
    expect((yield* search({ alias: "docs" })).structuredContent).toMatchObject({
      results: [{ text: expect.any(String) }],
    })
    expect(JSON.stringify(yield* search({ alias: "docs", includeText: false }))).not.toContain(
      'text\\":',
    )
    expect(JSON.stringify(yield* search({ alias: "doc" }))).toContain("Saved aliases: docs.")
    expect(JSON.stringify(yield* search({}))).toContain("The query has no search text")
  }),
)

/** Run the stdio server and exchange single JSON-RPC lines with it, like a host process. */
const startStdioServer = (
  layer: Layer.Layer<never, unknown, Stdio.Stdio> = pixMcpStdioLayer(
    "test",
    defaultApplicationLayer,
  ).pipe(Layer.provide(defaultApplicationLayer)),
) =>
  Effect.gen(function* () {
    const stdin = yield* Queue.make<Uint8Array, Cause.Done<void>>()
    const stdout = yield* Queue.make<string | Uint8Array, Cause.Done<void>>()
    const responses = yield* Queue.make<string, Cause.Done<void>>()
    const serverLayer = layer.pipe(
      Layer.provide(
        Stdio.layerTest({
          stdin: Stream.fromQueue(stdin),
          stdout: () => Sink.fromQueue(stdout),
        }),
      ),
    )
    const fiber = yield* Layer.launch(serverLayer).pipe(Effect.forkChild)
    yield* Stream.fromQueue(stdout).pipe(
      Stream.map((chunk) => (typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk)),
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach((line) => Queue.offer(responses, line)),
      Effect.forkChild,
    )
    const send = (message: object) =>
      Queue.offer(
        stdin,
        new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n"),
      )
    const receive = Queue.take(responses).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(McpSchema.JsonRpcResponse))),
      Effect.timeout("2 seconds"),
    )
    return { send, receive, stdin, fiber }
  })

it.effect("stdio serves the first tool call without a handshake and stops on EOF", () =>
  Effect.gen(function* () {
    const { send, receive, stdin, fiber } = yield* startStdioServer()
    yield* send({
      id: 1,
      method: "tools/call",
      params: {
        name: "query",
        arguments: { query: "test", top: 1 },
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "pix-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    })
    expect(yield* receive).toMatchObject({
      id: 1,
      result: { structuredContent: { results: [{ rank: 1 }] } },
    })

    yield* Queue.end(stdin)
    const exit = yield* Fiber.await(fiber)

    expect(Exit.hasInterrupts(exit)).toBe(true)
  }),
)

it.effect.each(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"])(
  "stdio serves clients that start with a %s handshake",
  (protocolVersion) =>
    Effect.gen(function* () {
      const { send, receive } = yield* startStdioServer()
      yield* send({
        id: 1,
        method: "initialize",
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: "pix-test", version: "1.0.0" },
        },
      })
      expect(yield* receive).toMatchObject({
        id: 1,
        result: {
          protocolVersion,
          instructions: expect.stringMatching(
            /project_list.*pix --help.*docs \{"query":"test","top":1/s,
          ),
        },
      })

      yield* send({ method: "notifications/initialized" })
      yield* send({ id: 2, method: "tools/list" })
      expect(yield* receive).toMatchObject({
        id: 2,
        result: { tools: expect.arrayContaining([expect.objectContaining({ name: "query" })]) },
      })
      yield* send({
        id: 3,
        method: "tools/call",
        params: { name: "query", arguments: { query: "test" } },
      })
      expect(yield* receive).toMatchObject({
        id: 3,
        result: { content: [{ type: "text", text: expect.stringContaining('"rank":1') }] },
      })
    }),
)

it.effect("the production server starts with an unreadable config and names it in the query", () =>
  Effect.gen(function* () {
    const previous = process.cwd()
    const directory = mkdtempSync(join(tmpdir(), "pix-mcp-"))
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        process.chdir(previous)
        vi.unstubAllEnvs()
        rmSync(directory, { recursive: true, force: true })
      }),
    )
    mkdirSync(join(directory, ".pix"))
    writeFileSync(join(directory, ".pix", "config.json"), "{ broken")
    process.chdir(directory)
    vi.stubEnv("PIX_QUERY_LOG", join(directory, "log"))

    const { send, receive } = yield* startStdioServer(McpLayer)
    yield* send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "pix-test", version: "1.0.0" },
      },
    })
    expect(yield* receive).toMatchObject({ id: 1, result: { serverInfo: { name: "pix" } } })
    yield* send({ method: "notifications/initialized" })
    yield* send({
      id: 2,
      method: "tools/call",
      params: { name: "query", arguments: { query: "test" } },
    })
    expect(yield* receive).toMatchObject({
      id: 2,
      result: {
        isError: true,
        content: [{ text: expect.stringContaining(".pix/config.json") }],
      },
    })
    const [day] = readdirSync(join(directory, "log"))
    expect(JSON.parse(readFileSync(join(directory, "log", day!), "utf8"))).toMatchObject({
      project: process.cwd(),
      request: { query: "test" },
      error: expect.stringContaining(".pix/config.json"),
    })
  }).pipe(Effect.scoped),
)

it.live("the MCP server serializes overlapping query executions", () =>
  Effect.gen(function* () {
    const active = yield* Ref.make(0)
    const maximum = yield* Ref.make(0)
    const indexLayer = Layer.succeed(IndexProject, {
      index: () =>
        Effect.gen(function* () {
          const current = yield* Ref.updateAndGet(active, (value) => value + 1)
          yield* Ref.update(maximum, (value) => Math.max(value, current))
          yield* Effect.sleep("25 millis")
          yield* Ref.update(active, (value) => value - 1)
          return {
            success: true,
            refresh: "none",
            status: {
              chunks: 0,
              files: 0,
              totalLines: 0,
              byteSize: 0,
              validationErrors: [],
            },
            durationMs: 0,
            cacheHits: 0,
            cacheMisses: 0,
            reusedFiles: 0,
            processedFiles: 0,
            diagnostics: [],
            missingParsers: [],
            newlyMissingParsers: [],
            devices: {},
            excludedRepositories: [],
          } as const
        }),
    })
    const queryLayer = Layer.succeed(QueryProject, {
      prepareModels: Effect.void,
      queryProject: () =>
        Effect.succeed({
          dense: { model: "test", identity: "test" },
          results: [],
          validationErrors: [],
        }),
    })
    const client = yield* makeTestClient(
      Layer.mergeAll(
        indexLayer,
        queryLayer,
        Layer.mock(QueryAliasStore, { list: Effect.succeed([]) }),
        Layer.mock(ProjectRegistry, {}),
        Layer.mock(ProjectSearch, {}),
        Layer.mock(QueryLog, { append: () => Effect.void }),
      ),
    )

    yield* Effect.all(
      [
        client.callTool({ name: "query", arguments: { query: "first" } }),
        client.callTool({ name: "query", arguments: { query: "second" } }),
      ],
      { concurrency: "unbounded" },
    )

    expect(yield* Ref.get(maximum)).toBe(1)
  }),
)

const readInstructions = (config: string) =>
  Effect.gen(function* () {
    const applicationLayer = testLayer({ contents: { ".pix/config.json": config } })
    const { send, receive } = yield* startStdioServer(
      pixMcpStdioLayer("test", applicationLayer).pipe(Layer.provide(applicationLayer)),
    )
    yield* send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "pix-test", version: "1.0.0" },
      },
    })
    return JSON.stringify(yield* receive)
  })

it.effect("suggests lower tests in the instructions only while the setting is off", () =>
  Effect.gen(function* () {
    const disabled = yield* readInstructions('{"testFiles":{"lower":false}}')
    expect(disabled).toContain("--lower-tests on")
    const enabled = yield* readInstructions("{}")
    expect(enabled).toContain("pix --help")
    expect(enabled).not.toContain("--lower-tests")
  }),
)

it.effect("starts with an invalid config", () =>
  Effect.gen(function* () {
    expect(yield* readInstructions('{"testFiles":1}')).toContain("pix --help")
    expect(yield* readInstructions("not JSON")).toContain("pix --help")
  }),
)

it.effect("asks to install parsers in the instructions when there are none", () =>
  Effect.gen(function* () {
    const parserStoreLayer = Layer.mock(ParserStore, {
      installed: Effect.succeed(new Set<ParserName>()),
    })
    const { send, receive } = yield* startStdioServer(
      pixMcpStdioLayer("test", defaultApplicationLayer).pipe(
        Layer.provide(Layer.merge(defaultApplicationLayer, parserStoreLayer)),
      ),
    )
    yield* send({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "pix-test", version: "1.0.0" },
      },
    })
    expect(yield* receive).toMatchObject({
      result: { instructions: expect.stringContaining("pix parser add") },
    })
  }),
)
