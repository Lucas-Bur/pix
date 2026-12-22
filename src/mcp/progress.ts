import { Context, Effect, Option, Schema } from "effect"
import { McpRequestContext, type ProgressNotification, ProgressToken } from "effect/ai/McpSchema"

/** Some hosts give up on a call that stays silent, so the state is repeated while nothing changes. */
const INTERVAL = "2 seconds"

/** Takes the latest activity of the current tool call. */
export const ActivityReporter = Context.Reference<(activity: string) => void>(
  "pix/ActivityReporter",
  { defaultValue: () => () => {} },
)

const isProgressToken = Schema.is(ProgressToken)

/** Report the activity of a tool call for as long as it runs, if the client asked for progress. */
export const withProgress = <A, E, R>(
  send: (notification: typeof ProgressNotification.payloadSchema.Type) => Effect.Effect<void>,
  call: Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const request = yield* Effect.serviceOption(McpRequestContext)
    const progressToken = Option.getOrUndefined(request)?.requestMetadata?.progressToken
    if (!isProgressToken(progressToken)) return yield* call

    let activity = "Working"
    let progress = 0
    const report = Effect.suspend(() =>
      send({
        progressToken,
        progress: ++progress,
        message: activity,
      }),
    )
    yield* Effect.sleep(INTERVAL).pipe(
      Effect.andThen(report),
      Effect.forever,
      Effect.ignore,
      Effect.forkScoped,
    )
    return yield* call.pipe(
      Effect.provideService(ActivityReporter, (latest) => {
        activity = latest
      }),
    )
  }).pipe(Effect.scoped)
