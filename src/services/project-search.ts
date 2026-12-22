import { spawn } from "node:child_process"
import { text } from "node:stream/consumers"

import { Effect, Layer, Schema } from "effect"

import { ProjectSearchError } from "../domain/errors.js"
import { ModelServerEntry } from "../domain/model-server.js"
import { ProjectSearch } from "../domain/ports.js"
import { ProjectQueryResponseSchema, QueryRequestSchema } from "../domain/query.js"
import { errorText } from "../lib/errors/error-format.js"

const encodeRequest = Schema.encodeEffect(Schema.fromJsonString(QueryRequestSchema))
const decodeResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      ProjectQueryResponseSchema,
      Schema.Struct({
        error: Schema.Literal(true),
        message: Schema.String,
        cause: Schema.optional(Schema.String),
      }),
    ]),
  ),
)

/** Run pix in `root` and return its complete output. */
const runPix = (entry: string, root: string, request: string) =>
  Effect.tryPromise({
    try: async (signal) => {
      const child = spawn(process.execPath, [entry, "project", "query", "--json", "--cwd", root], {
        signal,
        windowsHide: true,
      })
      const failed = new Promise<never>((_, reject) => child.once("error", reject))
      // A child that exits early closes its input. Its output explains the reason.
      child.stdin.on("error", () => {})
      child.stdin.end(request)
      const [stdout, stderr] = await Promise.race([
        Promise.all([text(child.stdout), text(child.stderr)]),
        failed,
      ])
      return { stdout, stderr }
    },
    catch: (cause) =>
      new ProjectSearchError({ message: `Could not start pix in ${root}`, path: root, cause }),
  })

/**
 * Search each project in a pix process of its own, because adapters and native libraries resolve
 * project files against the process directory. The processes share the loaded models.
 */
export const ProjectSearchLive = Layer.succeed(ProjectSearch, {
  search: (root, request) =>
    Effect.gen(function* () {
      const fail = (message: string, cause?: unknown) =>
        new ProjectSearchError({ message: `${root}: ${message}`, path: root, cause })
      const entry = yield* ModelServerEntry
      if (!entry) return yield* fail("Searching several projects needs the pix executable")
      const input = yield* encodeRequest(request).pipe(
        Effect.mapError((cause) => fail("Invalid request", cause)),
      )
      const { stdout, stderr } = yield* runPix(entry, root, input)
      const response = yield* decodeResponse(stdout).pipe(
        Effect.mapError((cause) => fail(stderr.trim() || "pix returned no result", cause)),
      )
      if ("error" in response) return yield* fail(errorText(response))
      return response
    }),
})
