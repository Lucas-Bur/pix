import { Effect, Option, Schema } from "effect"
import { Command, Flag } from "effect/cli"

import { JsonOutput } from "../cli-output.js"
import {
  DEFAULT_CONFIG,
  denseSettingsIdentity,
  llamaEmbedder,
  LocalLlamaUrlSchema,
  ONNX_CONFIG,
  RerankCandidatesSchema,
  SPARSE_ENCODERS,
  type Config,
} from "../domain/config.js"
import { ConfigValidationError } from "../domain/errors.js"
import {
  DEFAULT_LLAMA_EMBEDDING_MODEL,
  DEFAULT_RERANKER,
  LLAMA_EMBEDDING_PRESETS,
  managesDense,
  managesReranker,
} from "../domain/llama-models.js"
import { SPARSE_MODEL_REGISTRY } from "../domain/models.js"
import { ConfigStore, Display, ModelRegistry } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"

/** Flags shared by the project settings command and its setup alias. */
export const setupFlags = {
  backend: Flag.Literals("backend", ["onnx", "llama.cpp"]).pipe(
    Flag.withDescription("Dense backend to save"),
    Flag.optional,
  ),
  model: Flag.String("model").pipe(
    Flag.withSchema(Schema.NonEmptyString),
    Flag.withDescription("ONNX model ID or llama.cpp embedding preset and server alias"),
    Flag.optional,
  ),
  serverUrl: Flag.String("server-url").pipe(
    Flag.withSchema(LocalLlamaUrlSchema),
    Flag.withMetavar("URL"),
    Flag.withDescription("Use an existing Dense server at this origin instead of starting one"),
    Flag.optional,
  ),
  sparse: Flag.Literals("sparse", ["onnx", "llama.cpp"]).pipe(
    Flag.withDescription("Runtime of the learned Sparse document encoder"),
    Flag.optional,
  ),
  reranker: Flag.Literals("reranker", ["off", "llama.cpp"]).pipe(
    Flag.withDescription("Optional second-stage reranker (default: off)"),
    Flag.optional,
  ),
  rerankerUrl: Flag.String("reranker-url").pipe(
    Flag.withSchema(LocalLlamaUrlSchema),
    Flag.withMetavar("URL"),
    Flag.withDescription("Use an existing rank-pooling server instead of starting one"),
    Flag.optional,
  ),
  candidates: Flag.Int("rerank-candidates").pipe(
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Hybrid candidate pool sent to the reranker (1–100, default: 20)"),
    Flag.optional,
  ),
}

/** Effect CLI inputs mapped to the project settings. */
type SetupInput = Command.Command.Config.Infer<typeof setupFlags>

const sparseRuntime = ({ model }: Config["sparseEmbedder"]) =>
  SPARSE_MODEL_REGISTRY[model]?.runtime ?? "onnx"

const describe = (config: Config) => ({
  backend: config.embedder.llamaServer ? "llama.cpp" : "onnx",
  denseServerMode: config.embedder.llamaServer
    ? managesDense(config.embedder.model, config.embedder.llamaServer)
      ? "managed"
      : "external"
    : null,
  sparseBackend: sparseRuntime(config.sparseEmbedder),
  rerankerMode: config.reranker ? "llama.cpp" : "off",
  rerankerServerMode: config.reranker
    ? managesReranker(config.reranker)
      ? "managed"
      : "external"
    : null,
  config,
})

const invalidChoice = (path: string, message: string) =>
  new ConfigValidationError({ message, errors: [{ path, message }] })

const chooseLlamaModel = (input: SetupInput, current: Config["embedder"], interactive: boolean) =>
  Effect.gen(function* () {
    const display = yield* Display
    const currentServer = current.llamaServer
    const fallback = currentServer ? current.model : DEFAULT_LLAMA_EMBEDDING_MODEL
    const presetIds = [...LLAMA_EMBEDDING_PRESETS.keys()]
    const external = currentServer && !managesDense(current.model, currentServer)
    const choices = presetIds.map((id) => ({ value: id, label: id }))
    if (external)
      choices.unshift({ value: "", label: `Keep ${current.model} at ${currentServer.url}` })
    const model = interactive
      ? yield* display.select("Dense model preset", choices, external ? "" : fallback)
      : Option.getOrElse(input.model, () => fallback)
    if (model === "" && external) return current
    const sameModel = currentServer !== undefined && model === current.model
    const preset = LLAMA_EMBEDDING_PRESETS.get(model)
    const selectingPreset = Boolean(external && interactive) || Option.isSome(input.model)
    const server =
      sameModel && !selectingPreset
        ? currentServer
        : (preset ?? (sameModel ? currentServer : undefined))
    if (!server) {
      return yield* invalidChoice(
        "embedder.model",
        `Unknown GGUF preset "${model}". Available presets: ${presetIds.join(", ")}`,
      )
    }
    const defaults = sameModel
      ? current
      : { ...llamaEmbedder(model, server), device: current.device }
    return {
      ...defaults,
      llamaServer: Option.match(input.serverUrl, {
        onNone: () => server,
        onSome: (url) => ({ ...server, url, managed: false }),
      }),
    }
  })

const chooseOnnxModel = (input: SetupInput, current: Config["embedder"], interactive: boolean) =>
  Effect.gen(function* () {
    const display = yield* Display
    const registry = yield* ModelRegistry
    if (Option.isSome(input.serverUrl)) {
      return yield* invalidChoice(
        "embedder.llamaServer.url",
        "Select --backend llama.cpp to set the Dense server URL.",
      )
    }
    const fallback = current.llamaServer ? ONNX_CONFIG.embedder.model : current.model
    const ids = yield* registry.list
    const model = interactive
      ? yield* display.select(
          "ONNX model",
          ids.map((id) => ({ value: id, label: id })),
          ids.includes(fallback) ? fallback : ONNX_CONFIG.embedder.model,
        )
      : Option.getOrElse(input.model, () => fallback)
    const info = yield* registry.get(model)
    if (Option.isNone(info))
      return yield* invalidChoice("embedder.model", `Unknown ONNX model "${model}"`)
    const { llamaServer, ...onnx } = current
    if (!llamaServer && model === current.model) return onnx
    return {
      ...onnx,
      model,
      dtype: info.value.defaultDtype,
      batchSize: ONNX_CONFIG.embedder.batchSize,
    }
  })

const chooseEmbedder = (input: SetupInput, current: Config["embedder"], interactive: boolean) =>
  Effect.gen(function* () {
    const display = yield* Display
    const existing = current.llamaServer ? "llama.cpp" : "onnx"
    const backend = interactive
      ? yield* display.select(
          "Dense embedding backend",
          [
            { value: "llama.cpp", label: "llama.cpp · pix starts the local server" },
            { value: "onnx", label: "ONNX · built into pix, runs without llama.cpp" },
          ],
          existing,
        )
      : Option.getOrElse(input.backend, () => existing)
    return yield* backend === "llama.cpp"
      ? chooseLlamaModel(input, current, interactive)
      : chooseOnnxModel(input, current, interactive)
  })

const chooseSparse = (input: SetupInput, current: Config["sparseEmbedder"], interactive: boolean) =>
  Effect.gen(function* () {
    const display = yield* Display
    const existing = sparseRuntime(current)
    const runtime = interactive
      ? yield* display.select(
          "Sparse encoder runtime",
          [
            { value: "llama.cpp", label: "llama.cpp · smaller model, faster indexing" },
            { value: "onnx", label: "ONNX · built into pix, runs without llama.cpp" },
          ],
          existing,
        )
      : Option.getOrElse(input.sparse, () => existing)
    if (runtime === existing) return current
    return {
      ...current,
      ...(runtime === "llama.cpp" ? SPARSE_ENCODERS["llama.cpp"] : SPARSE_ENCODERS.onnx),
    }
  })

const chooseReranker = (input: SetupInput, current: Config["reranker"], interactive: boolean) =>
  Effect.gen(function* () {
    const display = yield* Display
    const fallback = current ? "llama.cpp" : "off"
    const external = current && !managesReranker(current)
    const mode = interactive
      ? yield* display.select(
          "Optional reranker after hybrid fusion",
          [
            { value: "off", label: "Off · use the hybrid ranking" },
            { value: "llama.cpp", label: "BGE reranker · reorder the fused shortlist" },
            ...(external ? [{ value: "external", label: `Keep reranker at ${current.url}` }] : []),
          ],
          external ? "external" : fallback,
        )
      : Option.getOrElse(input.reranker, () => fallback)
    if (mode === "off") {
      if (Option.isSome(input.rerankerUrl) || Option.isSome(input.candidates)) {
        return yield* invalidChoice(
          "reranker",
          "Select --reranker llama.cpp to set its URL or candidate count.",
        )
      }
      return undefined
    }
    if (mode === "external") return current
    const usePreset = (external && interactive) || Option.isSome(input.reranker)
    const defaults = usePreset ? DEFAULT_RERANKER : (current ?? DEFAULT_RERANKER)
    return {
      ...defaults,
      url: Option.getOrElse(input.rerankerUrl, () => defaults.url),
      candidates: Option.getOrElse(
        input.candidates,
        () => current?.candidates ?? defaults.candidates,
      ),
      ...(Option.isSome(input.rerankerUrl) && { managed: false }),
    }
  })

/** Inspect the resolved config used by CLI and MCP. */
export const showProjectConfig = Effect.gen(function* () {
  const display = yield* Display
  const store = yield* ConfigStore
  const status = describe(
    yield* store.readConfig.pipe(
      Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
    ),
  )
  yield* display.text(JSON.stringify(status, null, 2))
  yield* display.json(status)
}).pipe(Effect.catch(reportError))

/** Show the settings without prompting or writing. */
export const showConfigCommand = Command.make("show", {}, () => showProjectConfig).pipe(
  Command.withDescription("Show the resolved project configuration used by the CLI and MCP"),
)

/** Select and persist the embedding backend and optional reranker. */
export const configureProject = (input: SetupInput) =>
  Effect.gen(function* () {
    const display = yield* Display
    const store = yield* ConfigStore
    const previous = yield* store.healConfig.pipe(
      Effect.map(({ config }) => config),
      Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(DEFAULT_CONFIG)),
    )
    const interactive = Object.values(input).every((value) => Option.isNone<unknown>(value))
    const { reranker: currentReranker, ...base } = previous
    if (Option.isSome(input.candidates)) {
      yield* Schema.decodeUnknownEffect(RerankCandidatesSchema)(input.candidates.value).pipe(
        Effect.mapError(() =>
          invalidChoice("reranker.candidates", "Rerank candidates must be between 1 and 100."),
        ),
      )
    }
    const embedder = yield* chooseEmbedder(input, previous.embedder, interactive)
    const sparseEmbedder = yield* chooseSparse(input, previous.sparseEmbedder, interactive)
    const reranker = yield* chooseReranker(input, currentReranker, interactive)
    const config = { ...base, embedder, sparseEmbedder, ...(reranker && { reranker }) }
    yield* store.writeConfig(config)
    const status = describe(config)
    const embeddingsChanged =
      denseSettingsIdentity(previous.embedder) !== denseSettingsIdentity(embedder) ||
      previous.sparseEmbedder.model !== sparseEmbedder.model
    yield* display.log(
      `Saved ${config.embedder.model} (${status.backend}${status.denseServerMode ? `, ${status.denseServerMode}` : ""}), Sparse on ${status.sparseBackend} and reranker ${status.rerankerMode}.`,
      "success",
    )
    if (embeddingsChanged)
      yield* display.log(
        "Run pix index to refresh the project's index. Restart any running pix MCP process to load the new embedding settings.",
        "info",
      )
    yield* display.json(status)
  }).pipe(Effect.catch(reportError))

/** Compatibility alias for the project settings menu. */
export const setupCommand = Command.make("setup", setupFlags, (input) =>
  Effect.gen(function* () {
    const json = yield* JsonOutput
    return yield* json && Object.values(input).every((value) => Option.isNone<unknown>(value))
      ? showProjectConfig
      : configureProject(input)
  }),
).pipe(
  Command.withDescription(
    "Choose the Dense and Sparse backends and optional reranker for this project",
  ),
  Command.withExamples([
    { command: "pix config setup", description: "Open the project settings menu" },
    {
      command: "pix config setup --backend llama.cpp --model f2llm-v2-80m",
      description: "Select the local F2LLM preset",
    },
    {
      command: "pix config setup --sparse llama.cpp",
      description: "Encode Sparse vectors with llama.cpp",
    },
    {
      command: "pix config setup --reranker off",
      description: "Disable reranking while keeping the Dense settings",
    },
  ]),
)
