import { Effect, Exit, Scope, Semaphore } from "effect"

import type { InferenceError } from "../domain/errors.js"

/**
 * Share one resource, such as a model server, that can disappear while pix runs. An
 * `InferenceError` replaces it and repeats the call once. A failed start is not remembered, so a
 * long-running process recovers when, for example, the network is back.
 */
export const makeRestartable = <A, E, R>(acquire: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const parent = yield* Scope.Scope
    const lock = yield* Semaphore.make(1)
    let current: { readonly value: A; readonly scope: Scope.Closeable } | undefined

    const open = lock.withPermits(1)(
      Effect.gen(function* () {
        if (current) return current
        const scope = yield* Scope.fork(parent)
        const value = yield* acquire.pipe(
          Scope.provide(scope),
          Effect.onError(() => Scope.close(scope, Exit.void)),
        )
        current = { value, scope }
        return current
      }),
    )

    const use = <B, E2, R2>(run: (value: A) => Effect.Effect<B, E2 | InferenceError, R2>) =>
      Effect.gen(function* () {
        const used = yield* open
        return yield* run(used.value).pipe(
          Effect.catchIf(
            (error): error is InferenceError =>
              typeof error === "object" &&
              error !== null &&
              "_tag" in error &&
              error._tag === "InferenceError",
            () =>
              Effect.gen(function* () {
                // Parallel calls fail together. Only the first one replaces the resource.
                if (current === used) {
                  current = undefined
                  yield* Scope.close(used.scope, Exit.void)
                }
                return yield* run((yield* open).value)
              }),
          ),
        )
      })

    return { get: Effect.map(open, ({ value }) => value), use } as const
  })
