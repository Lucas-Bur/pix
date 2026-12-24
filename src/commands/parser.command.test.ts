import { expect, it } from "@effect/vitest"
import { Effect, Layer, Ref } from "effect"

import {
  assertCommandError,
  expectJsonEntry,
  expectLogEntry,
  runCommand,
} from "../../tests/test-utils/command.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { ParserError } from "../domain/errors.js"
import type { ParserName } from "../domain/parsers.js"
import { ParserStore } from "../domain/ports.js"
import {
  makeParserCommand,
  parserAddCommand,
  parserListCommand,
  parserRemoveCommand,
  selectParsers,
} from "./parser.js"

const run = runCommand(
  makeParserCommand([parserListCommand, parserAddCommand, parserRemoveCommand]),
)

/** Parser store in memory. */
const storeLayer = (...names: readonly ParserName[]) =>
  Layer.effect(
    ParserStore,
    Effect.map(Ref.make<ReadonlySet<ParserName>>(new Set(names)), (parsers) => ({
      installed: Ref.get(parsers),
      usable: () => Ref.get(parsers),
      install: (name: ParserName) =>
        Ref.modify(parsers, (known) => [!known.has(name), new Set([...known, name])]),
      remove: (name: ParserName) =>
        Ref.modify(parsers, (known) => [
          known.has(name),
          new Set([...known].filter((other) => other !== name)),
        ]),
    })),
  )

const setup = (parserStoreLayer: Layer.Layer<ParserStore>, selected?: readonly string[]) => {
  const { ref, layer } = silentDisplay(undefined, selected)
  return { ref, app: testLayer({ displayLayer: layer, parserStoreLayer }) }
}

it.effect("pix parser add installs the named parsers", () => {
  const { ref, app } = setup(storeLayer("go"))
  return Effect.gen(function* () {
    yield* run(["add", "python", "go"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toEqual({ added: ["python"], removed: [], installed: ["go", "python"] }),
    )
  }).pipe(Effect.provide(app))
})

it.effect("pix parser remove reports only parsers that were installed", () => {
  const { ref, app } = setup(storeLayer("go", "rust"))
  return Effect.gen(function* () {
    yield* run(["remove", "go", "java"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toEqual({ added: [], removed: ["go"], installed: ["rust"] }),
    )
    yield* run(["remove", "java"])
    yield* expectLogEntry(ref, { severity: "info", messageIncludes: "Nothing to change" })
  }).pipe(Effect.provide(app))
})

it.effect("pix parser lists the parsers when it cannot open a menu", () => {
  const { ref, app } = setup(storeLayer("go"))
  return Effect.gen(function* () {
    yield* run(["--json"])
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toMatchObject({
        parsers: expect.arrayContaining([
          expect.objectContaining({ name: "go", installed: true }),
          expect.objectContaining({ name: "rust", installed: false }),
        ]),
      }),
    )
  }).pipe(Effect.provide(app))
})

it.effect("the menu installs checked parsers and removes unchecked ones", () => {
  const { ref, app } = setup(storeLayer("go", "java"), ["go", "rust"])
  return Effect.gen(function* () {
    yield* selectParsers
    expect((yield* Ref.get(ref)).find(({ _tag }) => _tag === "multiSelect")).toMatchObject({
      selected: ["go", "java"],
    })
    yield* expectJsonEntry(ref, (data) =>
      expect(data).toEqual({ added: ["rust"], removed: ["java"], installed: ["go", "rust"] }),
    )
  }).pipe(Effect.provide(app))
})

it.effect("pix parser add reports a failed download", () => {
  const { ref, app } = setup(
    Layer.mock(ParserStore, {
      install: () => new ParserError({ message: "Could not install the parser go" }),
    }),
  )
  return assertCommandError(run(["add", "go"]), ref, "PARSER_ERROR").pipe(Effect.provide(app))
})

it.effect("a failure names the parsers that were already changed", () => {
  const fails = (name: ParserName) =>
    name === "rust" ? new ParserError({ message: "Failed: rust" }) : Effect.succeed(true)
  const { ref, app } = setup(Layer.mock(ParserStore, { install: fails, remove: fails }))
  return Effect.gen(function* () {
    yield* Effect.exit(run(["add", "go", "rust"]))
    yield* expectLogEntry(ref, { severity: "error", messageIncludes: "Installed before that: go" })
    yield* Effect.exit(run(["remove", "go", "rust"]))
    yield* expectLogEntry(ref, { severity: "error", messageIncludes: "Removed before that: go" })
  }).pipe(Effect.provide(app))
})
