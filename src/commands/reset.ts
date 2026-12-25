import { Clock, Effect } from "effect"
import { Command } from "effect/cli"

import { ResetIndex } from "../application/reset-index.js"
import { Display } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"
import { formatBytes } from "../lib/formatting/search-output.js"

/** CLI command: pix reset [--json] */
export const resetCommand = Command.make("reset", {}, () =>
  Effect.gen(function* () {
    const d = yield* Display
    const start = yield* Clock.currentTimeMillis
    const svc = yield* ResetIndex
    const result = yield* d.spinner("Resetting index...", svc.reset)
    const end = yield* Clock.currentTimeMillis
    const elapsedMs = end - start

    yield* d.json({
      status: "ok",
      deletedChunks: result.deletedChunks,
      deletedVectors: result.deletedVectors,
      freedBytes: result.freedBytes,
      elapsedMs,
    })

    const deletedParts = [
      result.deletedChunks ? "chunk rows" : null,
      result.deletedVectors ? "vector rows" : null,
    ].filter((part): part is string => part !== null)

    if (deletedParts.length === 0) {
      yield* d.log("Nothing to reset.", "info")
    } else {
      yield* d.log(`Deleted: ${deletedParts.join(", ")}`, "success")
      yield* d.log(`Freed: ${formatBytes(result.freedBytes)}`, "info")
      yield* d.log(`Time: ${elapsedMs}ms`, "info")
    }
  }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Delete the index of the current project. Settings and aliases stay, and so do the embeddings in the shared cache, so the next index is fast",
  ),
  Command.withShortDescription("Delete the index of the current project"),
  Command.withExamples([
    { command: "pix reset", description: "Delete the index. The next query builds it again" },
  ]),
)
