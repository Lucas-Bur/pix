import { Context, DateTime, Effect, Exit, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"

import type { DisplayService, DisplayUpdatePayload } from "../domain/ports.js"
import { payloadText } from "./interactive-state.js"

const PROJECT_DIR = ".pix"
const LOG_DIR = `${PROJECT_DIR}/logs`
const LOG_FILE = `${LOG_DIR}/events.jsonl`

/** 1 MiB, enough for roughly a thousand queries. */
const MAX_BYTES = 1024 * 1024
/** Kept when the log is full. Half of it, so that only few entries need to rewrite the file. */
const KEPT_BYTES = MAX_BYTES / 2

const NEWLINE = 10

const JsonStringSchema = Schema.fromJsonString(Schema.Unknown)

/** Whether output is also written to the event log. A command that must not change files sets false. */
export const WritesEventLog = Context.Reference<boolean>("pix/WritesEventLog", {
  defaultValue: () => true,
})

/**
 * Replace the log with its newest entries. The rename keeps other processes from seeing half a
 * file. Entries that they append in the moment before it are lost.
 */
const removeOldEntries = (fs: typeof FileSystem.Service) =>
  Effect.gen(function* () {
    const kept = (yield* fs.readFile(LOG_FILE)).subarray(-KEPT_BYTES)
    const temporary = yield* fs.makeTempFileScoped({ directory: LOG_DIR, prefix: "events-" })
    yield* fs.writeFile(temporary, kept.subarray(kept.indexOf(NEWLINE) + 1))
    yield* fs.rename(temporary, LOG_FILE)
  }).pipe(Effect.scoped)

/**
 * Append a line to the event log of the project. No failure of the log reaches the command, not
 * even a defect, such as a temporary file that cannot be removed. If the log is full and cannot be
 * shortened, the entry is left out.
 */
export const appendLogEntry = (
  fs: typeof FileSystem.Service,
  entry: Record<string, unknown>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (!(yield* WritesEventLog)) return
    // Only a project has a log. Other directories stay unchanged.
    if (!(yield* fs.exists(PROJECT_DIR))) return
    const timestamp = DateTime.formatIso(yield* DateTime.now)
    const line = new TextEncoder().encode(`${JSON.stringify({ timestamp, ...entry })}\n`)
    if (yield* fs.exists(LOG_FILE)) {
      const { size } = yield* fs.stat(LOG_FILE)
      if (Number(size) + line.length > MAX_BYTES) yield* removeOldEntries(fs)
    } else yield* fs.makeDirectory(LOG_DIR, { recursive: true })
    yield* fs.writeFile(LOG_FILE, line, { flag: "a" })
  }).pipe(Effect.ignoreCause)

export const withLoggedEffect = <A, E, R>(
  fs: typeof FileSystem.Service,
  effect: Effect.Effect<A, E, R>,
  startEntry: Record<string, unknown>,
  stopEntry: Record<string, unknown>,
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    yield* appendLogEntry(fs, startEntry)
    const exit = yield* Effect.exit(effect)
    yield* appendLogEntry(fs, stopEntry)
    if (Exit.isSuccess(exit)) return exit.value
    return yield* Effect.failCause(exit.cause)
  })

export const makeJsonHandler =
  (fs: typeof FileSystem.Service): DisplayService["json"] =>
  (data) =>
    appendLogEntry(fs, { type: "json" }).pipe(
      Effect.andThen(Schema.encodeEffect(JsonStringSchema)(data).pipe(Effect.orDie)),
      Effect.andThen((encoded) => Effect.sync(() => process.stdout.write(`${encoded}\n`))),
    )

export const updatePayloadLog = (payload: DisplayUpdatePayload): Record<string, unknown> => ({
  type: "update",
  message: payloadText(payload),
  advanceBy: typeof payload === "string" ? undefined : payload.advanceBy,
  setTo: typeof payload === "string" ? undefined : payload.setTo,
  setToPercent: typeof payload === "string" ? undefined : payload.setToPercent,
})
