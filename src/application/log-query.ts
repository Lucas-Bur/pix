import { Cause, Clock, Effect, Exit } from "effect"

import { QueryLog } from "../domain/ports.js"
import type { QueryResponse } from "../domain/query.js"
import { errorText, formatError } from "../lib/errors/error-format.js"

/** What a query found, without source text. The channel scores tell why a result was ranked. */
const describeResponse = ({ root, indexRefresh, warnings, results }: QueryResponse) => ({
  root,
  indexRefresh,
  warnings,
  results: results.map(
    ({ text: _text, contextBefore: _before, contextAfter: _after, ...result }) => result,
  ),
})

/**
 * Record a query with its result, also when it failed or was interrupted. Ctrl-C during the spinner
 * of the CLI ends the process at once and leaves no entry. `client` tells the searches of agents
 * over MCP from those on the command line.
 */
export const logQuery = <E, R>(
  client: "cli" | "mcp",
  request: object,
  run: Effect.Effect<QueryResponse, E, R>,
) =>
  Effect.gen(function* () {
    const log = yield* QueryLog
    const start = yield* Clock.currentTimeMillis
    return yield* Effect.onExit(run, (exit) =>
      Effect.flatMap(Clock.currentTimeMillis, (end) =>
        log.append({
          client,
          project: process.cwd(),
          request,
          durationMs: end - start,
          ...(Exit.isSuccess(exit)
            ? describeResponse(exit.value)
            : {
                error: Cause.hasInterruptsOnly(exit.cause)
                  ? "interrupted"
                  : errorText(formatError(Cause.squash(exit.cause))),
              }),
        }),
      ),
    )
  })
