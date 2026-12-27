import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it } from "@effect/vitest"
import { Effect } from "effect"

import { ModelServerEntry } from "../domain/model-server.js"
import { ProjectSearch } from "../domain/ports.js"
import { errorText, formatError } from "../lib/errors/error-format.js"
import { ProjectSearchLive } from "./project-search.js"

/** Search with a script that takes the place of the pix executable. */
const searchWith = (script: string) =>
  Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.sync(() => realpathSync(mkdtempSync(join(tmpdir(), "pix-search-")))),
      (path) => Effect.sync(() => rmSync(path, { recursive: true, force: true })),
    )
    const entry = join(directory, "pix.mjs")
    writeFileSync(entry, script)
    return yield* Effect.flatMap(ProjectSearch, ({ search }) =>
      search("/notes", { query: "größe", top: 2 }),
    ).pipe(Effect.provideService(ModelServerEntry, entry), Effect.provide(ProjectSearchLive))
  })

it.effect("ProjectSearch sends the request to a pix process and decodes its response", () =>
  Effect.gen(function* () {
    const response = yield* searchWith(`
      import { text } from "node:stream/consumers"
      const { query, top } = JSON.parse(await text(process.stdin))
      const root = process.argv.at(-1)
      console.log(JSON.stringify({
        root, dense: { model: query, identity: String(top) },
        indexRefresh: { kind: "none", processedFiles: 0, reusedFiles: 0, cacheHits: 0, cacheMisses: 0 },
        results: [], validationErrors: [], warnings: [],
      }))`)
    expect(response).toMatchObject({
      root: "/notes",
      dense: { model: "größe", identity: "2" },
    })
  }),
)

it.effect("ProjectSearch names the project when its process fails", () =>
  Effect.gen(function* () {
    const reported = yield* Effect.flip(
      searchWith(
        `console.log(JSON.stringify({ error: true, code: "X", message: "No model", cause: "offline" }))`,
      ),
    )
    // The event log gets only the message, because the cause can quote source text.
    expect(reported.message).toBe("/notes: No model")
    expect(errorText(formatError(reported))).toBe("/notes: No model: offline")
    const crashed = yield* Effect.flip(
      searchWith(`process.stderr.write("out of memory"); process.exitCode = 1`),
    )
    expect(crashed.message).toBe("/notes: out of memory")
  }),
)
