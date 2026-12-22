import { expect, it } from "@effect/vitest"
import { Effect, Ref } from "effect"

import { assertCommandError, runCommand } from "../../tests/test-utils/command.js"
import { makeConfigJson } from "../../tests/test-utils/fixtures.js"
import { silentDisplay } from "../../tests/test-utils/silentDisplay.js"
import { testLayer } from "../../tests/test-utils/testLayer.js"
import { ConfigStore } from "../domain/ports.js"
import { healCommand } from "./config.js"
import { setupCommand } from "./settings.js"

const run = runCommand(healCommand)

it.effect("settings save the selected llama.cpp model preset and optional reranker", () =>
  Effect.gen(function* () {
    yield* runCommand(setupCommand)([
      "setup",
      "--backend",
      "llama.cpp",
      "--model",
      "f2llm-v2-80m",
      "--reranker",
      "llama.cpp",
    ])
    const store = yield* ConfigStore
    const config = yield* store.readConfig
    expect(config.embedder).toMatchObject({
      model: "f2llm-v2-80m",
      dtype: "q8",
      batchSize: 4,
      llamaServer: {
        url: "http://127.0.0.1:8080",
        dimensions: 320,
        queryPrefix: expect.stringContaining("Instruct:"),
      },
    })
    expect(config.reranker).toEqual({ url: "http://127.0.0.1:8091", candidates: 20 })
    yield* runCommand(setupCommand)(["setup", "--reranker", "off"])
    const disabled = yield* store.readConfig
    expect(disabled.embedder).toEqual(config.embedder)
    expect("reranker" in disabled).toBe(false)
    yield* runCommand(setupCommand)([
      "setup",
      "--backend",
      "onnx",
      "--model",
      "jinaai/jina-embeddings-v2-base-code",
    ])
    const restored = yield* store.readConfig
    expect(restored.embedder.llamaServer).toBeUndefined()
    expect(restored.embedder.model).toBe("jinaai/jina-embeddings-v2-base-code")
  }).pipe(Effect.provide(testLayer({ contents: { ".pix/config.json": makeConfigJson() } }))),
)

it.effect("settings switch the Sparse encoder between llama.cpp and ONNX", () =>
  Effect.gen(function* () {
    const store = yield* ConfigStore
    const setup = runCommand(setupCommand)
    const initial = yield* store.readConfig
    yield* setup(["setup", "--sparse", "llama.cpp"])
    const { embedder, sparseEmbedder } = yield* store.readConfig
    expect(embedder).toEqual(initial.embedder)
    expect(sparseEmbedder).toEqual({
      ...initial.sparseEmbedder,
      model: "opensearch-project/opensearch-neural-sparse-encoding-doc-v2-mini",
      modelRevision: "4af867a426867dfdd744097531046f4289a32fdd",
      batchSize: 8,
    })
    yield* setup(["setup", "--reranker", "off"])
    expect((yield* store.readConfig).sparseEmbedder).toEqual(sparseEmbedder)
    yield* setup(["setup", "--sparse", "onnx"])
    expect((yield* store.readConfig).sparseEmbedder).toEqual(initial.sparseEmbedder)
  }).pipe(Effect.provide(testLayer({ contents: { ".pix/config.json": makeConfigJson() } }))),
)

it.effect(
  "settings menu offers backend, model and reranker choices using the current defaults",
  () => {
    const { ref, layer } = silentDisplay()
    return Effect.gen(function* () {
      yield* runCommand(setupCommand)(["setup"])
      const entries = yield* Ref.get(ref)
      expect(
        entries.filter((entry) => entry._tag === "select").map((entry) => entry.message),
      ).toEqual([
        "Dense embedding backend",
        "ONNX model",
        "Sparse encoder runtime",
        "Optional reranker after hybrid fusion",
      ])
      const store = yield* ConfigStore
      const saved = yield* store.readConfig
      expect(saved.embedder.model).toBe("Xenova/all-MiniLM-L6-v2")
      expect(saved.reranker).toBeUndefined()
    }).pipe(
      Effect.provide(
        testLayer({ contents: { ".pix/config.json": makeConfigJson() }, displayLayer: layer }),
      ),
    )
  },
)

it.effect(
  "accepting the settings menu defaults preserves external server origins and shortlist size",
  () =>
    Effect.gen(function* () {
      const setup = runCommand(setupCommand)
      yield* setup([
        "setup",
        "--backend",
        "llama.cpp",
        "--model",
        "bekko-a25m",
        "--server-url",
        "http://127.0.0.1:8137",
        "--reranker",
        "llama.cpp",
        "--reranker-url",
        "http://127.0.0.1:8138",
        "--rerank-candidates",
        "42",
      ])
      const store = yield* ConfigStore
      const previous = yield* store.readConfig
      yield* setup(["setup"])
      expect(yield* store.readConfig).toEqual(previous)

      yield* setup(["setup", "--model", "bekko-a25m", "--reranker", "llama.cpp"])
      const managed = yield* store.readConfig
      expect(managed.embedder.llamaServer?.managed).toBeUndefined()
      expect(managed.reranker).toEqual({ url: "http://127.0.0.1:8091", candidates: 42 })
    }).pipe(Effect.provide(testLayer({ contents: { ".pix/config.json": makeConfigJson() } }))),
)

it.effect("pix config heal --json with healthy config emits success", () => {
  const { ref, layer } = silentDisplay()
  return Effect.gen(function* () {
    yield* run(["heal", "--json"])
    const entries = yield* Ref.get(ref)
    const jsonEntry = entries.find((e) => e._tag === "json")
    expect(jsonEntry).toBeDefined()
    if (jsonEntry && jsonEntry._tag === "json") {
      const data = jsonEntry.data as {
        conflicts: unknown[]
        config: { embedder: { model: string } }
      }
      expect(data.conflicts).toHaveLength(0)
      expect(data.config.embedder.model).toBe("Xenova/all-MiniLM-L6-v2")
    }
    const logEntries = entries.filter((e) => e._tag === "log")
    expect(logEntries.some((e) => e._tag === "log" && e.severity === "success")).toBe(true)
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": makeConfigJson() },
        displayLayer: layer,
      }),
    ),
  )
})

it.effect("pix config heal heals unsupported dtype with default", () => {
  const { ref, layer } = silentDisplay()
  return Effect.gen(function* () {
    yield* run(["heal"])
    const entries = yield* Ref.get(ref)
    const jsonEntry = entries.find((e) => e._tag === "json")
    expect(jsonEntry).toBeDefined()
    if (jsonEntry && jsonEntry._tag === "json") {
      const data = jsonEntry.data as {
        conflicts: Array<{ field: string; healed: boolean }>
        config: { embedder: { dtype: string } }
      }
      expect(data.conflicts).toHaveLength(1)
      expect(data.conflicts[0].field).toBe("embedder.dtype")
      expect(data.conflicts[0].healed).toBe(true)
      expect(data.config.embedder.dtype).toBe("fp32")
    }
  }).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": makeConfigJson({ embedder: { dtype: "q4" } }) },
        displayLayer: layer,
      }),
    ),
  )
})

it.effect("pix config heal --json fails on unknown model with ConfigHealError", () => {
  const { ref, layer } = silentDisplay()
  return assertCommandError(run(["heal", "--json"]), ref).pipe(
    Effect.provide(
      testLayer({
        contents: { ".pix/config.json": makeConfigJson({ embedder: { model: "foo/bar" } }) },
        displayLayer: layer,
      }),
    ),
  )
})
