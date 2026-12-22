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

import { indexFixtures, indexSeed } from "../../tests/test-utils/command.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { GetStatus } from "../application/get-status.js"
import { IndexProject } from "../application/index-project.js"
import { QueryProject } from "../application/query-project.js"
import { DEFAULT_CONFIG } from "../domain/config.js"
import { ConfigStore, ProjectRegistry, ProjectSearch, QueryAliasStore } from "../domain/ports.js"
import { PixMcpToolsLive, pixMcpStdioLayer } from "./server.js"

const defaultApplicationLayer = testLayer({
  contents: {
    ...indexFixtures,
    ".pix/aliases.json": JSON.stringify({ docs: { queryText: "test", options: {} } }),
  },
  indexSeed,
})

const makeTestClient = <E>(
  applicationLayer: Layer.Layer<
    | ConfigStore
    | IndexProject
    | QueryProject
    | GetStatus
    | QueryAliasStore
    | ProjectRegistry
    | ProjectSearch,
    E
  >,
) =>
  Effect.gen(function* () {
    const serverLayer = McpServer.layerHttp({
      name: "pix",
      version: "test",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
      registrations: PixMcpToolsLive,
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
    expect(client.tools.map((tool) => tool.name)).toEqual([
      "query",
      "project_list",
      "status",
      "index",
      "alias_list",
      "alias_add",
      "alias_remove",
      "alias_run",
    ])
  }),
)

it.effect("the MCP query tool publishes guidance and parameter descriptions", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const queryTool = client.tools.find((tool) => tool.name === "query")

    expect(queryTool?.description).toContain("Semantic discovery search")
    expect(queryTool?.description).toContain("noContent=true")
    expect(queryTool?.annotations).toMatchObject({
      title: "Semantic Repository Discovery",
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    })
    expect(queryTool?.inputSchema).toMatchObject({
      properties: {
        query: {
          description: expect.stringContaining("Natural-language description"),
        },
      },
    })
    expect(queryTool?.inputSchema).toHaveProperty(
      "properties.noContent.anyOf.0.description",
      expect.stringContaining("without loading source text"),
    )
    expect(queryTool?.inputSchema).toHaveProperty(
      "properties.profile.anyOf.0.description",
      expect.stringContaining("production retrieval profile"),
    )
  }),
)

it.effect("the MCP query tool returns the shared structured response", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({
      name: "query",
      arguments: { query: "test", top: 1, noContent: true },
    })

    expect(response.isError).not.toBe(true)
    expect(response.structuredContent).toMatchObject({
      indexRefresh: { kind: "none" },
      results: [{ file: expect.any(String), text: null }],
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
      arguments: { query: "test", roots: ["notes"], noContent: true },
    })
    expect(structuredContent).toMatchObject({ results: [{ root: "/notes", file: "a.md" }] })
    expect(JSON.stringify(structuredContent)).not.toContain("channels")
  })
})

it.effect("the MCP query tool reports invalid shared request parameters", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({
      name: "query",
      arguments: { top: 1 },
    })

    expect(response.isError).toBe(true)
    expect(response.content).toEqual([
      expect.objectContaining({
        type: "text",
        text: expect.stringMatching(/Missing.*query|query.*Missing/s),
      }),
    ])
  }),
)

it.effect("the MCP status tool returns structured index metadata", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({ name: "status", arguments: {} })

    expect(response.isError).not.toBe(true)
    expect(response.structuredContent).toMatchObject({
      chunks: 2,
      files: 2,
      model: "Xenova/all-MiniLM-L6-v2",
    })
  }),
)

it.effect("the MCP index tool returns the shared structured refresh result", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({ name: "index", arguments: {} })

    expect(response.isError).not.toBe(true)
    expect(response.structuredContent).toMatchObject({
      success: true,
      refresh: "none",
      status: { chunks: 2, files: 2 },
    })
  }),
)

it.effect("the MCP alias_list tool returns saved aliases", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({ name: "alias_list", arguments: {} })

    expect(response.isError).not.toBe(true)
    expect(response.structuredContent).toEqual({
      aliases: [{ name: "docs", query: "test", options: {} }],
    })
  }),
)

it.effect("the MCP alias_add tool persists a shared query request", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const added = yield* client.callTool({
      name: "alias_add",
      arguments: { name: "architecture", query: "hexagonal ports", top: 3 },
    })
    const listed = yield* client.callTool({ name: "alias_list", arguments: {} })

    expect(added.isError).not.toBe(true)
    expect(added.structuredContent).toEqual({
      name: "architecture",
      query: "hexagonal ports",
      options: { top: 3 },
    })
    expect(listed.structuredContent).toEqual({
      aliases: [
        { name: "architecture", query: "hexagonal ports", options: { top: 3 } },
        { name: "docs", query: "test", options: {} },
      ],
    })
  }),
)

it.effect("the MCP alias_remove tool removes a saved alias", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const removed = yield* client.callTool({
      name: "alias_remove",
      arguments: { name: "docs" },
    })
    const listed = yield* client.callTool({ name: "alias_list", arguments: {} })

    expect(removed.isError).not.toBe(true)
    expect(removed.structuredContent).toEqual({ removed: "docs" })
    expect(listed.structuredContent).toEqual({ aliases: [] })
  }),
)

it.effect("the MCP alias_run tool executes the saved query with shared overrides", () =>
  Effect.gen(function* () {
    const client = yield* makeTestClient(defaultApplicationLayer)
    const response = yield* client.callTool({
      name: "alias_run",
      arguments: { aliasName: "docs", top: 1, noContent: true },
    })

    expect(response.isError).not.toBe(true)
    expect(response.structuredContent).toMatchObject({
      indexRefresh: { kind: "none" },
      results: [{ text: null }],
    })
  }),
)

/** Run the stdio server and exchange single JSON-RPC lines with it, like a host process. */
const startStdioServer = Effect.gen(function* () {
  const stdin = yield* Queue.make<Uint8Array, Cause.Done<void>>()
  const stdout = yield* Queue.make<string | Uint8Array, Cause.Done<void>>()
  const responses = yield* Queue.make<string, Cause.Done<void>>()
  const serverLayer = pixMcpStdioLayer("test").pipe(
    Layer.provide(testLayer({ contents: indexFixtures, indexSeed })),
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
    const { send, receive, stdin, fiber } = yield* startStdioServer
    yield* send({
      id: 1,
      method: "tools/call",
      params: {
        name: "status",
        arguments: {},
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "pix-test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    })
    expect(yield* receive).toMatchObject({
      id: 1,
      result: { structuredContent: { chunks: 2, files: 2 } },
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
      const { send, receive } = yield* startStdioServer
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
        result: { protocolVersion, instructions: expect.stringContaining("project_list") },
      })

      yield* send({ method: "notifications/initialized" })
      yield* send({ id: 2, method: "tools/list" })
      expect(yield* receive).toMatchObject({
        id: 2,
        result: { tools: expect.arrayContaining([expect.objectContaining({ name: "query" })]) },
      })
      yield* send({ id: 3, method: "tools/call", params: { name: "status", arguments: {} } })
      expect(yield* receive).toMatchObject({
        id: 3,
        result: { content: [{ type: "text", text: expect.stringContaining('"chunks":2') }] },
      })
    }),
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
    const statusLayer = Layer.succeed(GetStatus, {
      getStatus: Effect.succeed({
        chunks: 0,
        files: 0,
        model: "",
        lastIndex: 0,
        totalLines: 0,
        byteSize: 0,
        validationErrors: [],
        diagnostics: [],
        devices: {},
      }),
    })
    const aliasLayer = Layer.succeed(QueryAliasStore, {
      save: (name, query, options) => Effect.succeed({ name, query, options }),
      list: Effect.succeed([]),
      get: (name) => Effect.die(new Error(`Unexpected alias read: ${name}`)),
      remove: () => Effect.void,
    })
    const client = yield* makeTestClient(
      Layer.mergeAll(
        indexLayer,
        queryLayer,
        statusLayer,
        aliasLayer,
        Layer.mock(ConfigStore, { readConfig: Effect.succeed(DEFAULT_CONFIG) }),
        Layer.mock(ProjectRegistry, {}),
        Layer.mock(ProjectSearch, {}),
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
