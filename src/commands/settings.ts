import { Effect, Option, Schema } from "effect"
import { Command, Flag } from "effect/cli"

import { JsonOutput } from "../cli-output.js"
import {
  DEFAULT_CONFIG,
  denseSettingsIdentity,
  llamaEmbedder,
  LocalLlamaUrlSchema,
  RerankCandidatesSchema,
  type Config,
} from "../domain/config.js"
import { ConfigValidationError } from "../domain/errors.js"
import {
  DEFAULT_RERANKER,
  LLAMA_EMBEDDING_PRESETS,
  managesDense,
  managesReranker,
} from "../domain/llama-models.js"
import { ConfigStore, Display } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"

/** Flags shared by the project settings command and its setup alias. */
export const setupFlags = {
  model: Flag.String("model").pipe(
    Flag.withSchema(Schema.NonEmptyString),
    Flag.withDescription("Dense embedding preset, or the alias of the model on your own server"),
    Flag.optional,
  ),
  serverUrl: Flag.String("server-url").pipe(
    Flag.withSchema(LocalLlamaUrlSchema),
    Flag.withMetavar("URL"),
    Flag.withDescription("Use an existing Dense server at this origin instead of starting one"),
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

const describe = (config: Config) => ({
  denseServerMode: managesDense(config.embedder.model, config.embedder.llamaServer)
    ? "managed"
    : "external",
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

/** Settings of a preset. A model of the user's own can only be named again to keep it. */
const selectPreset = (model: string, current: Config["embedder"]) => {
  const llamaServer = LLAMA_EMBEDDING_PRESETS.get(model)
  if (model === current.model)
    return Effect.succeed({ ...current, ...(llamaServer && { llamaServer }) })
  return llamaServer
    ? Effect.succeed({ ...llamaEmbedder(model, llamaServer), device: current.device })
    : invalidChoice(
        "embedder.model",
        `Unknown GGUF preset "${model}". Available presets: ${[...LLAMA_EMBEDDING_PRESETS.keys()].join(", ")}`,
      )
}

const askForModel = (current: Config["embedder"]) =>
  Effect.gen(function* () {
    const choices = [...LLAMA_EMBEDDING_PRESETS.keys()].map((id) => ({ value: id, label: id }))
    const external = !managesDense(current.model, current.llamaServer)
    if (external)
      choices.unshift({ value: "", label: `Keep ${current.model} at ${current.llamaServer.url}` })
    const unchanged = external ? "" : current.model
    const model = yield* (yield* Display).select("Dense model preset", choices, unchanged)
    return model === unchanged ? Option.none() : Option.some(model)
  })

const chooseEmbedder = (input: SetupInput, current: Config["embedder"], interactive: boolean) =>
  Effect.gen(function* () {
    const model = interactive ? yield* askForModel(current) : input.model
    const embedder = Option.isSome(model) ? yield* selectPreset(model.value, current) : current
    return Option.match(input.serverUrl, {
      onNone: () => embedder,
      onSome: (url) => ({
        ...embedder,
        llamaServer: { ...embedder.llamaServer, url, managed: false },
      }),
    })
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

/** Select and persist the Dense model and optional reranker. */
export const configureProject = (input: SetupInput) =>
  Effect.gen(function* () {
    const display = yield* Display
    const store = yield* ConfigStore
    const previous = yield* store.readConfig.pipe(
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
    const reranker = yield* chooseReranker(input, currentReranker, interactive)
    const config = { ...base, embedder, ...(reranker && { reranker }) }
    yield* store.writeConfig(config)
    const status = describe(config)
    const embeddingsChanged =
      denseSettingsIdentity(previous.embedder) !== denseSettingsIdentity(embedder)
    yield* display.log(
      `Saved ${config.embedder.model} (${status.denseServerMode} server) and reranker ${status.rerankerMode}.`,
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
  Command.withDescription("Choose the Dense model and optional reranker for this project"),
  Command.withExamples([
    { command: "pix config setup", description: "Open the project settings menu" },
    {
      command: "pix config setup --model f2llm-v2-80m",
      description: "Select the local F2LLM preset",
    },
    {
      command: "pix config setup --reranker off",
      description: "Disable reranking while keeping the Dense settings",
    },
  ]),
)
