import { expect, it } from "@effect/vitest"
import { Effect, Option, Ref } from "effect"

import { runCommand } from "../../tests/test-utils/command.js"
import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { ConfigStore } from "../domain/ports.js"
import { makeConfigCommand } from "./config.js"
import { configureProject } from "./settings.js"

const setup = runCommand(makeConfigCommand([]))
/** The command itself opens the menu only in a terminal. */
const openMenu = configureProject({
  model: Option.none(),
  serverUrl: Option.none(),
  reranker: Option.none(),
  rerankerUrl: Option.none(),
  candidates: Option.none(),
})

it.effect("settings save the selected llama.cpp model preset and optional reranker", () =>
  Effect.gen(function* () {
    yield* setup(["config", "--model", "f2llm-v2-80m", "--reranker", "on"])
    const store = yield* ConfigStore
    const config = yield* store.readConfig
    expect(config.embedder).toMatchObject({
      model: "f2llm-v2-80m",
      batchSize: 4,
      llamaServer: {
        url: "http://127.0.0.1:8080",
        dimensions: 320,
        queryPrefix: expect.stringContaining("Instruct:"),
      },
    })
    expect(config.reranker).toEqual({
      enabled: true,
      url: "http://127.0.0.1:8091",
      candidates: 20,
    })
    yield* setup(["config", "--reranker", "off"])
    const disabled = yield* store.readConfig
    expect(disabled.embedder).toEqual(config.embedder)
    expect(disabled.reranker).toMatchObject({ enabled: false })
  }).pipe(Effect.provide(testLayer({ contents: { ".pix/config.json": makeConfigJson() } }))),
)

it.effect("settings menu offers model and reranker choices using the current defaults", () => {
  const { ref, layer } = silentDisplay()
  return Effect.gen(function* () {
    yield* openMenu
    const entries = yield* Ref.get(ref)
    expect(
      entries.filter((entry) => entry._tag === "select").map((entry) => entry.message),
    ).toEqual(["Dense model preset", "Optional reranker after hybrid fusion"])
    const store = yield* ConfigStore
    const saved = yield* store.readConfig
    expect(saved.embedder.model).toBe("f2llm-v2-80m")
    expect(saved.reranker).toBeUndefined()
  }).pipe(
    Effect.provide(
      testLayer({ contents: { ".pix/config.json": makeConfigJson() }, displayLayer: layer }),
    ),
  )
})

it.effect(
  "accepting the settings menu defaults preserves external server origins and shortlist size",
  () =>
    Effect.gen(function* () {
      yield* setup([
        "config",
        "--model",
        "bekko-a25m",
        "--server-url",
        "http://127.0.0.1:8137",
        "--reranker-url",
        "http://127.0.0.1:8138",
        "--rerank-candidates",
        "42",
      ])
      const store = yield* ConfigStore
      const previous = yield* store.readConfig
      yield* openMenu
      expect(yield* store.readConfig).toEqual(previous)

      yield* setup(["config", "--model", "bekko-a25m"])
      expect((yield* store.readConfig).embedder.llamaServer.managed).toBeUndefined()
    }).pipe(Effect.provide(testLayer({ contents: { ".pix/config.json": makeConfigJson() } }))),
)

it.effect("switching the reranker off and on keeps its server and shortlist size", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const url = "http://127.0.0.1:8138"
    yield* setup(["config", "--reranker-url", url, "--rerank-candidates", "42"])
    const configured = yield* store.readConfig
    expect(configured.reranker).toEqual({ enabled: true, managed: false, url, candidates: 42 })

    yield* setup(["config", "--reranker", "off"])
    expect((yield* store.readConfig).reranker).toEqual({ ...configured.reranker, enabled: false })
    yield* openMenu
    expect((yield* store.readConfig).reranker).toMatchObject({ enabled: false })

    yield* setup(["config", "--reranker", "on"])
    expect(yield* store.readConfig).toEqual(configured)
  }).pipe(Effect.provide(testLayer({ contents: { ".pix/config.json": makeConfigJson() } }))),
)
