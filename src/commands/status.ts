import { DateTime, Effect } from "effect"
import { Command } from "effect/cli"

import { GetStatus } from "../application/get-status.js"
import { findMissingParsers } from "../application/missing-parsers.js"
import { Display } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"
import { formatDevices, formatDeviceWarnings } from "../lib/formatting/devices.js"
import { formatDiagnostics, formatMissingParsers } from "../lib/formatting/diagnostics.js"

/** CLI command: pix status [--json] */
export const statusCommand = Command.make("status", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const svc = yield* GetStatus
    const result = yield* svc.getStatus

    const missingParsers = yield* findMissingParsers(result.diagnostics)
    yield* d.json({ ...result, ...(missingParsers.length > 0 && { missingParsers }) })

    if (result.lastIndex === 0) {
      return yield* d.log(`${process.cwd()} has no index yet. Run pix index to create it.`, "info")
    }
    const lastIndexStr = DateTime.formatLocal(DateTime.makeUnsafe(result.lastIndex), {
      dateStyle: "medium",
      timeStyle: "short",
    })
    yield* d.log(`Indexed: ${result.chunks} chunks across ${result.files} files`, "info")
    yield* d.log(`Model: ${result.model}`, "info")
    yield* d.log(`Total lines: ${result.totalLines.toLocaleString()}`, "info")
    yield* d.log(`Index size: ${result.byteSize.toLocaleString()} bytes`, "info")
    yield* d.log(`Last indexed: ${lastIndexStr}`, "info")
    yield* Effect.forEach(formatDevices(result.devices), (line) => d.log(line, "info"))
    yield* Effect.forEach(formatDeviceWarnings(result.devices), (line) => d.log(line, "warn"))

    if (result.validationErrors.length > 0) {
      yield* d.log(`Warnings: ${result.validationErrors[0].message}`, "warn")
    }
    const missing = formatMissingParsers(missingParsers)
    if (missing) yield* d.log(missing, "warn")
    const { title, lines } = formatDiagnostics(result.diagnostics)
    if (lines.length > 0) yield* d.note(lines.join("\n"), title)
  }).pipe(
    Effect.catchTags({
      StoreError: reportError,
    }),
  ),
).pipe(
  Command.withDescription(
    "Show the size of the index, its model and devices, the last refresh, and the files that were left out. To find out why pix does not work, run pix doctor",
  ),
  Command.withShortDescription("Show index, model, and diagnostic status"),
  Command.withExamples([
    { command: "pix status", description: "Show the index of the current project" },
    {
      command: "pix status --json | jq '.diagnostics'",
      description: "List all files that were left out or split along lines",
    },
  ]),
)
