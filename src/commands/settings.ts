import { Effect, Option, Schema } from "effect"
import { Command, Flag } from "effect/cli"

import {
  activeReranker,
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
  unknownPreset,
} from "../domain/llama-models.js"
import { ConfigStore, Display } from "../domain/ports.js"
import { NonEmptyTextSchema } from "../domain/text.js"
import { reportError } from "../lib/errors/error-format.js"

/** Flags shared by the project settings command and its setup alias. */
export const setupFlags = {
  model: Flag.String("model").pipe(
    Flag.withSchema(Schema.NonEmptyString),
    Flag.withMetavar("MODEL"),
    Flag.withDescription(
      `Embedding model: ${[...LLAMA_EMBEDDING_PRESETS.keys()].join(", ")}, or the alias of the model on your own server`,
    ),
    Flag.optional,
  ),
  serverUrl: Flag.String("server-url").pipe(
    Flag.withSchema(LocalLlamaUrlSchema),
    Flag.withMetavar("URL"),
    Flag.withDescription(
      "Use your own llama-server for embeddings, for example http://127.0.0.1:8080, instead of starting one",
    ),
    Flag.optional,
  ),
  reranker: Flag.Literals("reranker", ["on", "off"]).pipe(
    Flag.withDescription("Let a second model reorder the best results (default: off)"),
    Flag.optional,
  ),
  rerankerUrl: Flag.String("reranker-url").pipe(
    Flag.withSchema(LocalLlamaUrlSchema),
    Flag.withMetavar("URL"),
    Flag.withDescription("Use your own llama-server for the reranker instead of starting one"),
    Flag.optional,
  ),
  candidates: Flag.Int("rerank-candidates").pipe(
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Results that the reranker reorders, 1 to 100 (default: 20)"),
    Flag.optional,
  ),
  lowerTests: Flag.Literals("lower-tests", ["on", "off"]).pipe(
    Flag.withDescription(
      "Rank test files a little lower, for projects where they come before the code they test (default: off)",
    ),
    Flag.optional,
  ),
  testPaths: Flag.String("test-path").pipe(
    Flag.withSchema(NonEmptyTextSchema),
    Flag.withMetavar("PATTERN"),
    Flag.withDescription(
      "Also treat files that match this gitignore-style pattern as tests, and rank test files lower; may be repeated, replaces the saved patterns",
    ),
    Flag.atLeast(0),
    Flag.map((paths) => (paths.length > 0 ? Option.some(paths) : Option.none())),
  ),
}

/** Effect CLI inputs mapped to the project settings. */
type SetupInput = Command.Command.Config.Infer<typeof setupFlags>

const describe = (config: Config) => ({
  denseServerMode: managesDense(config.embedder.model, config.embedder.llamaServer)
    ? "managed"
    : "external",
  rerankerMode: activeReranker(config) ? "on" : "off",
  rerankerServerMode: config.reranker
    ? managesReranker(config.reranker)
      ? "managed"
      : "external"
    : null,
  lowerTests: config.testFiles.lower ? "on" : "off",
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
    : invalidChoice("embedder.model", unknownPreset(model))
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

const askForReranker = (current: Config["reranker"]) =>
  Effect.gen(function* () {
    const external = current && !managesReranker(current)
    const enabled = external ? "external" : "on"
    const mode = yield* (yield* Display).select(
      "Optional reranker after hybrid fusion",
      [
        { value: "off", label: "Off · use the hybrid ranking" },
        { value: "on", label: "BGE reranker · reorder the fused shortlist" },
        ...(external ? [{ value: "external", label: `Reranker at ${current.url}` }] : []),
      ],
      activeReranker({ reranker: current }) ? enabled : "off",
    )
    if (mode === "off") return current && { ...current, enabled: false }
    const candidates = current?.candidates ?? DEFAULT_RERANKER.candidates
    return mode === "external" && current
      ? { ...current, enabled: true }
      : { ...DEFAULT_RERANKER, candidates }
  })

/** Switching the reranker off keeps its settings. Another setting of the reranker switches it on. */
const chooseReranker = (
  { reranker, rerankerUrl, candidates }: SetupInput,
  current: Config["reranker"],
) =>
  Effect.gen(function* () {
    const changesSettings = Option.isSome(rerankerUrl) || Option.isSome(candidates)
    if (Option.contains(reranker, "off")) {
      if (changesSettings) {
        return yield* invalidChoice(
          "reranker",
          "Use --reranker on to set the URL or the candidate count.",
        )
      }
      return current && { ...current, enabled: false }
    }
    if (Option.isNone(reranker) && !changesSettings) return current
    return {
      ...(current ?? DEFAULT_RERANKER),
      enabled: true,
      ...(Option.isSome(rerankerUrl) && { url: rerankerUrl.value, managed: false }),
      ...(Option.isSome(candidates) && { candidates: candidates.value }),
    }
  })

const askForTests = (current: Config["testFiles"]) =>
  Effect.gen(function* () {
    const lower = yield* (yield* Display).select(
      "Rank of test files",
      [
        { value: "off", label: "Same as other files" },
        { value: "on", label: "A little lower · production code comes first more often" },
      ],
      current.lower ? "on" : "off",
    )
    return { ...current, lower: lower === "on" }
  })

/** Patterns switch the lower rank on, unless the same call switches it off. */
const chooseTests = (
  { lowerTests, testPaths }: SetupInput,
  current: Config["testFiles"],
): Config["testFiles"] => ({
  lower: Option.match(lowerTests, {
    onNone: () => Option.isSome(testPaths) || current.lower,
    onSome: (value) => value === "on",
  }),
  paths: Option.getOrElse(testPaths, () => current.paths),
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
  yield* display.text(JSON.stringify(status, null, 2), "Settings shown")
  yield* display.json(status)
}).pipe(Effect.catch(reportError))

/** Show the settings without prompting or writing. */
export const showConfigCommand = Command.make("show", {}, () => showProjectConfig).pipe(
  Command.withDescription(
    "Show all settings of this project, including the defaults that .pix/config.json leaves out",
  ),
  Command.withShortDescription("Show all settings, including defaults"),
  Command.withExamples([{ command: "pix config show", description: "Print the settings as JSON" }]),
)

/** Select and persist the Dense model, the optional reranker, and the rank of test files. */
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
    const reranker = interactive
      ? yield* askForReranker(currentReranker)
      : yield* chooseReranker(input, currentReranker)
    const testFiles = interactive
      ? yield* askForTests(previous.testFiles)
      : chooseTests(input, previous.testFiles)
    const config = { ...base, embedder, testFiles, ...(reranker && { reranker }) }
    yield* store.writeConfig(config)
    const status = describe(config)
    const embeddingsChanged =
      denseSettingsIdentity(previous.embedder) !== denseSettingsIdentity(embedder)
    yield* display.log(
      `Saved ${config.embedder.model} (${status.denseServerMode} server), reranker ${status.rerankerMode}, and lower rank for tests ${status.lowerTests}.`,
      "success",
    )
    if (embeddingsChanged)
      yield* display.log(
        "Run pix index to refresh the project's index. Restart any running pix MCP process to load the new embedding settings.",
        "info",
      )
    yield* display.json(status)
  }).pipe(Effect.catch(reportError))
