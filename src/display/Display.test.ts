import { describe, expect, it } from "@effect/vitest"
import type { FileTree } from "@lucas-bur/effect-memfs"
import { Effect, Layer, Ref, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { vi } from "vitest"

import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { InferenceError } from "../domain/errors.js"
import { Display } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"
import { JsonDisplayLive } from "./json-display.js"

describe("SilentDisplay", () => {
  it.effect("records log messages with severity", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.log("Syncing files...", "info")
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "log", message: "Syncing files...", severity: "info" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records json data entries", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.json({ chunks: 42, files: 3 })
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "json", data: { chunks: 42, files: 3 } }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("spinner passes through effect result", () => {
    const { layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      const result = yield* d.spinner("Loading...", Effect.succeed("hello"))
      expect(result).toBe("hello")
    }).pipe(Effect.provide(layer))
  })

  it.effect("spinner passes through effect failure", () => {
    const { layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      const exit = yield* d.spinner("Failing...", Effect.fail("boom")).pipe(Effect.exit)
      expect(exit._tag).toBe("Failure")
    }).pipe(Effect.provide(layer))
  })

  it.effect("captures multiple log calls in order", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.log("Starting...", "info")
      yield* d.log("Done!", "success")
      yield* d.log("Something failed", "error")
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([
        { _tag: "log", message: "Starting...", severity: "info" },
        { _tag: "log", message: "Done!", severity: "success" },
        { _tag: "log", message: "Something failed", severity: "error" },
      ])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records intro entries", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.intro("pix")
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "intro", title: "pix" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records outro entries", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.outro("Done!")
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "outro", message: "Done!" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records note entries with optional title", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.note("Add .pix to .gitignore", "Reminder")
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([
        { _tag: "note", content: "Add .pix to .gitignore", title: "Reminder" },
      ])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records updateInteractive entries", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.updateInteractive("Scanned 12 files")
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "updateInteractive", message: "Scanned 12 files" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records updateInteractive with advanceBy", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.updateInteractive({ message: "Embedding...", advanceBy: 5 })
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([
        { _tag: "updateInteractive", message: "Embedding...", advanceBy: 5 },
      ])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records updateInteractive with setTo", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.updateInteractive({ message: "Done", setTo: 47 })
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "updateInteractive", message: "Done", setTo: 47 }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records updateInteractive with setToPercent", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.updateInteractive({ message: "Halfway", setToPercent: 50 })
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "updateInteractive", message: "Halfway", setToPercent: 50 }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("progress bar passes through effect result", () => {
    const { layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      const result = yield* d.progress({ message: "Embedding...", max: 47 }, Effect.succeed(42))
      expect(result).toBe(42)
    }).pipe(Effect.provide(layer))
  })

  it.effect("progress bar records options", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.progress({ message: "Embedding...", max: 47 }, Effect.void)
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "progress", message: "Embedding...", max: 47 }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("records text entries", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.text("src/foo.ts:1-10 (score: 0.950)")
      const entries = yield* Ref.get(ref)
      expect(entries).toEqual([{ _tag: "text", message: "src/foo.ts:1-10 (score: 0.950)" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("captures all entry types in order", () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      const d = yield* Display
      yield* d.intro("pix")
      yield* d.log("Running...", "info")
      yield* d.spinner("Indexing...", Effect.succeed(42))
      yield* d.updateInteractive("Scanned 12 files")
      yield* d.progress({ message: "Embedding...", max: 47 }, Effect.void)
      yield* d.note("Tips")
      yield* d.text("result line")
      yield* d.json({ ok: true })
      yield* d.outro("Done")
      const entries = yield* Ref.get(ref)
      expect(entries.map((e) => e._tag)).toEqual([
        "intro",
        "log",
        "spinner",
        "updateInteractive",
        "progress",
        "note",
        "text",
        "json",
        "outro",
      ])
    }).pipe(Effect.provide(layer))
  })
})

describe("JsonDisplay file logging", () => {
  const makeJsonDisplayLayer = (contents: FileTree = { ".pix/config.json": "{}" }) =>
    Layer.provideMerge(JsonDisplayLive, memoryFsLayer(contents))

  const fullLog = Array.from(
    { length: 10_000 },
    (_, index) =>
      `${JSON.stringify({ timestamp: "2026-12-01T00:00:00.000Z", message: `${index}`, padding: "ä".repeat(30) })}\n`,
  ).join("")

  const readLogEntries = () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem
      const content = yield* fs.readFileString(".pix/logs/events.jsonl")
      return content
        .trim()
        .split("\n")
        .map((line) =>
          Schema.decodeSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))(
            line,
          ),
        )
    })

  it.effect("writes log entry to .pix/logs/events.jsonl", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.log("test message", "info")

      const entries = yield* readLogEntries()
      expect(entries[0]).toMatchObject({
        severity: "info",
        message: "test message",
      })
      expect(entries[0].timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("creates log directory if missing", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.intro("pix")

      const fs = yield* FileSystem
      const dirExists = yield* fs.exists(".pix/logs")
      expect(dirExists).toBe(true)
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("leaves a directory without a project unchanged", () =>
    Effect.gen(function* () {
      yield* (yield* Display).intro("pix")
      expect(yield* (yield* FileSystem).exists(".pix")).toBe(false)
    }).pipe(Effect.provide(makeJsonDisplayLayer({}))),
  )

  it.effect("appends multiple entries as newline-delimited JSON", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.log("first", "info")
      yield* d.log("second", "warn")
      yield* d.outro("done")

      const entries = yield* readLogEntries()
      expect(entries).toHaveLength(3)
      expect(entries[0]).toMatchObject({ severity: "info", message: "first" })
      expect(entries[1]).toMatchObject({ severity: "warn", message: "second" })
      expect(entries[2]).toMatchObject({ type: "outro", message: "done" })
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("logs of a text only what the caller names", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.text("src/a.ts:1-2\nconst secret = 1", "src/a.ts:1-2")
      yield* d.text("const secret = 1")
      const [named, unnamed] = yield* readLogEntries()
      expect(named).toMatchObject({ type: "text", message: "src/a.ts:1-2" })
      expect(Object.keys(unnamed)).toEqual(["timestamp", "type"])
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("logs an error without the text of its cause", () =>
    Effect.gen(function* () {
      const write = vi.spyOn(process.stdout, "write").mockReturnValue(true)
      yield* reportError(
        new InferenceError({ message: "embedding failed", cause: new Error("const secret = 1") }),
      ).pipe(Effect.exit, Effect.ensuring(Effect.sync(() => write.mockRestore())))
      const [entry] = yield* readLogEntries()
      expect(entry).toMatchObject({ message: "INFERENCE_ERROR: embedding failed" })
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("keeps the newest entries within 1 MiB", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem
      yield* (yield* Display).log("newest", "info")

      expect(Number((yield* fs.stat(".pix/logs/events.jsonl")).size)).toBeLessThan(600_000)
      const entries = yield* readLogEntries()
      expect(entries.length).toBeGreaterThan(1000)
      expect(entries[0].message).not.toBe("0")
      expect(entries.slice(-2)).toMatchObject([{ message: "9999" }, { message: "newest" }])
      // No temporary file stays behind.
      expect(yield* fs.readDirectory(".pix/logs")).toEqual(["events.jsonl"])
    }).pipe(
      Effect.provide(
        makeJsonDisplayLayer({
          ".pix/logs/events.jsonl": fullLog,
        }),
      ),
    ),
  )

  it.effect("does not fail when the temporary file of a full log cannot be removed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem
      const busy = Layer.succeed(FileSystem, {
        ...fs,
        makeTempFileScoped: (options) =>
          Effect.acquireRelease(fs.makeTempFile(options), () => Effect.die(new Error("EBUSY"))),
      })
      const exit = yield* Effect.flatMap(Display, (d) => d.log("newest", "info")).pipe(
        Effect.provide(JsonDisplayLive.pipe(Layer.provide(busy))),
        Effect.exit,
      )
      expect(exit._tag).toBe("Success")
    }).pipe(Effect.provide(memoryFsLayer({ ".pix/logs/events.jsonl": fullLog }))),
  )

  it.effect("prints the result of a command when the log cannot be written", () =>
    Effect.gen(function* () {
      const write = vi.spyOn(process.stdout, "write").mockReturnValue(true)
      const print = vi.spyOn(console, "log").mockReturnValue()
      yield* (yield* Display).json({ ok: true })
      const written = write.mock.calls.map(([text]) => text)
      const printed = print.mock.calls
      write.mockRestore()
      print.mockRestore()
      expect(written).toEqual(['{"ok":true}\n'])
      expect(printed).toEqual([])
      // A file has the name of the log directory.
    }).pipe(Effect.provide(makeJsonDisplayLayer({ ".pix/logs": "" }))),
  )

  it.effect("records spinner start/stop entries", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.spinner("Indexing...", Effect.void)

      const entries = yield* readLogEntries()
      expect(entries).toHaveLength(2)
      expect(entries[0]).toMatchObject({ type: "spinner-start", message: "Indexing..." })
      expect(entries[1]).toMatchObject({ type: "spinner-stop" })
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("records progress start/stop entries", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.progress({ message: "Embedding...", max: 10 }, Effect.void)

      const entries = yield* readLogEntries()
      expect(entries).toHaveLength(2)
      expect(entries[0]).toMatchObject({
        type: "progress-start",
        message: "Embedding...",
        max: 10,
      })
      expect(entries[1]).toMatchObject({ type: "progress-stop" })
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("records updateInteractive for string payload", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.updateInteractive("Just a message")

      const entries = yield* readLogEntries()
      expect(entries[0]).toMatchObject({ type: "update", message: "Just a message" })
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("records updateInteractive for advanceBy payload", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.updateInteractive({ message: "Advancing", advanceBy: 5 })

      const entries = yield* readLogEntries()
      expect(entries[0]).toMatchObject({ type: "update", message: "Advancing", advanceBy: 5 })
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("records updateInteractive for setTo payload", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.updateInteractive({ message: "Setting", setTo: 42 })

      const entries = yield* readLogEntries()
      expect(entries[0]).toMatchObject({ type: "update", message: "Setting", setTo: 42 })
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )

  it.effect("records updateInteractive for setToPercent payload", () =>
    Effect.gen(function* () {
      const d = yield* Display
      yield* d.updateInteractive({ message: "Percent", setToPercent: 0.75 })

      const entries = yield* readLogEntries()
      expect(entries[0]).toMatchObject({
        type: "update",
        message: "Percent",
        setToPercent: 0.75,
      })
    }).pipe(Effect.provide(makeJsonDisplayLayer())),
  )
})
