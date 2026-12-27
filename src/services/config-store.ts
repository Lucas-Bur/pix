import { NodePath } from "@effect/platform-node"
import { Effect, Layer, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"

import { ConfigSchema, DEFAULT_CONFIG } from "../domain/config.js"
import type { Config } from "../domain/config.js"
import {
  ConfigError,
  ConfigMalformedError,
  ConfigNotFoundError,
  DiskFullError,
} from "../domain/errors.js"
import { LLAMA_EMBEDDING_PRESETS, unknownPreset } from "../domain/llama-models.js"
import { ConfigStore } from "../domain/ports.js"
import { decodeObjectWithErrors, invalidConfig } from "../lib/config/validation.js"
import { deepMerge } from "../lib/deep-merge.js"
import { withConfigError } from "../lib/errors/fs-error.js"
import { isPlatformReason } from "../lib/errors/platform-error.js"
import { readSettingsFile } from "./worktree.js"

const CONFIG_DIR = ".pix"
const CONFIG_PATH = `${CONFIG_DIR}/config.json`
const GITIGNORE_PATH = `${CONFIG_DIR}/.gitignore`

/** Decode the config and fill missing fields. */
const parseConfig = (content: string) =>
  Effect.gen(function* () {
    const parsed = yield* Schema.decodeEffect(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    )(content).pipe(
      Effect.mapError(
        (cause) =>
          new ConfigMalformedError({
            message: "Invalid JSON in .pix/config.json",
            path: CONFIG_PATH,
            cause,
          }),
      ),
    )
    // Missing server fields come from the preset of the model. Those of another model would give
    // wrong vectors without an error.
    const { embedder } = parsed
    const model = Predicate.hasProperty(embedder, "model")
      ? String(embedder.model)
      : DEFAULT_CONFIG.embedder.model
    const preset = LLAMA_EMBEDDING_PRESETS.get(model)
    const lacksServer = !preset && !Predicate.hasProperty(embedder, "llamaServer")
    const defaults = {
      ...DEFAULT_CONFIG,
      embedder: {
        ...DEFAULT_CONFIG.embedder,
        ...(!lacksServer && { llamaServer: preset }),
      },
    }
    const config = yield* decodeObjectWithErrors(ConfigSchema, deepMerge(defaults, parsed))
    // Checked last, because a misspelled name can be the reason.
    if (lacksServer)
      return yield* invalidConfig([{ path: "embedder.model", message: unknownPreset(model) }])
    return config
  })

const make = Effect.gen(function* () {
  const fs = yield* FileSystem

  const writeConfig = (config: Config): Effect.Effect<void, ConfigError | DiskFullError> =>
    Effect.gen(function* () {
      const encodeJson = Schema.fromJsonString(ConfigSchema)
      const configJson = yield* Schema.encodeEffect(encodeJson)(config).pipe(
        Effect.mapError((e) => new ConfigError({ message: "Failed to encode config", cause: e })),
      )
      yield* withConfigError(
        fs.makeDirectory(CONFIG_DIR, { recursive: true }),
        "create .pix directory",
        CONFIG_DIR,
      )
      yield* withConfigError(
        fs.writeFileString(GITIGNORE_PATH, "*\n"),
        "write .pix/.gitignore",
        GITIGNORE_PATH,
      )
      const temporaryPath = yield* withConfigError(
        fs.makeTempFileScoped({ directory: CONFIG_DIR, prefix: "config-" }),
        "create temporary configuration",
        CONFIG_PATH,
      )
      yield* withConfigError(
        fs.writeFileString(temporaryPath, configJson),
        "write config.json",
        CONFIG_PATH,
      )
      yield* withConfigError(
        fs.rename(temporaryPath, CONFIG_PATH),
        "replace config.json",
        CONFIG_PATH,
      )
    }).pipe(Effect.scoped)

  const readConfig = readSettingsFile(CONFIG_PATH).pipe(
    Effect.provideService(FileSystem, fs),
    Effect.provide(NodePath.layer),
    Effect.mapError((cause) =>
      isPlatformReason(cause, "NotFound")
        ? new ConfigNotFoundError({
            message:
              "Config file not found. Run pix index for defaults or pix config to choose settings.",
            path: CONFIG_PATH,
            cause,
          })
        : new ConfigError({ message: "Failed to read config.json", cause }),
    ),
    Effect.flatMap(parseConfig),
  )

  const configExists = fs.exists(CONFIG_PATH).pipe(Effect.orElseSucceed(() => false))

  return { writeConfig, readConfig, configExists } as const
})

export const ConfigStoreLive = Layer.effect(ConfigStore, make)
