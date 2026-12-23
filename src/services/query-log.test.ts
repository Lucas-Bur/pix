import { NodePath } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { TestClock } from "effect/testing"

import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { QueryLog } from "../domain/ports.js"
import { queryLogLayer } from "./query-log.js"

const inMemory = (directory: string | null) =>
  queryLogLayer(directory).pipe(
    Layer.provideMerge(
      Layer.merge(
        memoryFsLayer({
          log: { "2026-11-01.jsonl": "{}\n", "2026-12-01.jsonl": "{}\n", "notes.txt": "mine" },
        }),
        NodePath.layer,
      ),
    ),
  )

it.effect("appends one line per query and deletes days that are older than 30 days", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const { append } = yield* QueryLog
    yield* TestClock.setTime(Date.UTC(2026, 11, 23, 12))
    yield* append({ query: "first" })
    yield* append({ query: "second" })

    expect([...(yield* fs.readDirectory("log"))].sort()).toEqual([
      "2026-12-01.jsonl",
      "2026-12-23.jsonl",
      "notes.txt",
    ])
    expect(yield* fs.readFileString("log/2026-12-23.jsonl")).toBe(
      '{"time":"2026-12-23T12:00:00.000Z","query":"first"}\n{"time":"2026-12-23T12:00:00.000Z","query":"second"}\n',
    )
  }).pipe(Effect.provide(inMemory("log"))),
)

it.effect("keeps nothing when the log is off", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    yield* (yield* QueryLog).append({ query: "secret" })
    expect(yield* fs.readDirectory("log")).toHaveLength(3)
  }).pipe(Effect.provide(inMemory(null))),
)
