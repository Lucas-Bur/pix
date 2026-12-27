import { Socket } from "node:net"

import { Deferred, Effect, Layer, Sink, Stdio, Stream } from "effect"

/**
 * After stdin has ended, a client that takes nothing for this long no longer reads. Node reports it
 * after one to two such periods, because it only compares the unsent bytes at the end of each.
 */
const STALL_MS = 3_000

/** Call `onStall` once the reader of stdout takes nothing although output is waiting. */
const watchReader = (onStall: () => void) => {
  // Writes to a file are synchronous, so they never wait.
  if (!(process.stdout instanceof Socket)) return
  process.stdout.setTimeout(STALL_MS, () => {
    if (process.stdout.writableLength > 0) onStall()
  })
}

/**
 * Run a stdio server until its client is gone, also when the client left output unread. Effect's
 * stdio protocol alone never ends then: it repeats a failed write forever, waits after the end of
 * stdin until everything is written, and cannot interrupt a request whose response is waiting for a
 * place in the full output queue. So everything after that point is dropped instead of written.
 */
export const launchForClient = <E, R>(server: Layer.Layer<never, E, R | Stdio.Stdio>) =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const clientGone = yield* Deferred.make<void>()
    const stalled = yield* Deferred.make<void>()

    const connection = Stdio.make({
      ...stdio,
      stdin: stdio.stdin.pipe(
        Stream.interruptWhen(Deferred.await(clientGone)),
        Stream.onEnd(
          Effect.sync(() =>
            watchReader(() => {
              Deferred.doneUnsafe(stalled, Effect.void)
              Deferred.doneUnsafe(clientGone, Effect.void)
            }),
          ),
        ),
      ),
      stdout: (options) =>
        Sink.fromTransform((upstream, scope) =>
          stdio
            .stdout(options)
            .transform(upstream, scope)
            .pipe(
              Effect.raceFirst(
                Effect.flatMap(Deferred.await(clientGone), () => Effect.fail("gone")),
              ),
              Effect.catch(() =>
                Effect.andThen(
                  Deferred.succeed(clientGone, undefined),
                  Sink.drain.transform(upstream, scope),
                ),
              ),
            ),
        ),
    })

    return yield* Layer.build(server).pipe(
      // A signal interrupts this before the server stops, and nobody waits for the output then.
      Effect.andThen(
        Effect.onInterrupt(Effect.never, () => Deferred.succeed(clientGone, undefined)),
      ),
      Effect.scoped,
      Effect.provideService(Stdio.Stdio, connection),
      // Node cannot cancel a write that has started, and it would keep the process alive. All
      // resources are released here.
      Effect.ensuring(
        Deferred.await(stalled).pipe(
          Effect.andThen(Effect.sync(() => process.exit())),
          Effect.forkDetach,
        ),
      ),
    )
  })
