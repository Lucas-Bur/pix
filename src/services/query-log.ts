import { Clock, Effect, Layer, Path } from "effect"
import { FileSystem } from "effect/FileSystem"

import { QueryLog } from "../domain/ports.js"
import { queryLogDirectory } from "../lib/model-directory.js"

const DAY_MS = 86_400_000
const KEPT_DAYS = 30

const dayOf = (time: number) => new Date(time).toISOString().slice(0, 10)

/**
 * One file per day, so several servers can append at the same time while old days are deleted. Only
 * the user can read the files, because queries can name confidential things.
 */
const make = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path.Path

    const deleteOldDays = Effect.gen(function* () {
      const oldest = dayOf((yield* Clock.currentTimeMillis) - KEPT_DAYS * DAY_MS)
      const old = (yield* fs.readDirectory(directory)).filter(
        (file) => /^\d{4}-\d\d-\d\d\.jsonl$/u.test(file) && file.slice(0, 10) < oldest,
      )
      yield* Effect.forEach(old, (file) => fs.remove(path.join(directory, file)))
    }).pipe(Effect.ignore)

    const append = (entry: object) =>
      Effect.gen(function* () {
        const time = yield* Clock.currentTimeMillis
        const file = path.join(directory, `${dayOf(time)}.jsonl`)
        // A new day is the moment for a long-running server to delete an old one.
        if (!(yield* fs.exists(file))) yield* deleteOldDays
        yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
        const line = JSON.stringify({ time: new Date(time).toISOString(), ...entry })
        yield* fs.writeFileString(file, `${line}\n`, { flag: "a", mode: 0o600 })
      }).pipe(Effect.ignore)

    return { append } as const
  })

/** Query log in `directory`, or one that keeps nothing when the directory is `null`. */
export const queryLogLayer = (directory: string | null) =>
  directory === null
    ? Layer.succeed(QueryLog, { append: () => Effect.void })
    : Layer.effect(QueryLog, make(directory))

/** Production query log of the user. */
export const QueryLogLive = Layer.unwrap(Effect.sync(() => queryLogLayer(queryLogDirectory())))
