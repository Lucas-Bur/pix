import { Context, DateTime, Effect, Layer, Option, Result } from "effect"

import {
  activeReranker,
  DEFAULT_CONFIG,
  denseModelIdentity,
  denseModelName,
  type Config,
} from "../domain/config.js"
import {
  countNeededParsers,
  UNKNOWN_FILE_TYPE,
  type IndexDiagnostic,
} from "../domain/diagnostics.js"
import type { AllConfigErrors, StoreError } from "../domain/errors.js"
import { fitsContract, INDEX_CONTENT_VERSION } from "../domain/index-data.js"
import {
  DEFAULT_LLAMA_EMBEDDING_MODEL,
  LLAMA_EMBEDDING_PRESETS,
  managesDense,
  managesReranker,
  RERANKER_MODEL,
} from "../domain/llama-models.js"
import type { ParserName } from "../domain/parsers.js"
import {
  ConfigStore,
  ModelServer,
  ProjectRegistry,
  QueryAliasStore,
  Scanner,
  SetupInspector,
} from "../domain/ports.js"
import { DEFAULT_ALIAS, type QueryAlias } from "../domain/query-alias.js"
import type { IndexInspection, SetupCheck, SetupCheckId } from "../domain/setup.js"
import {
  SPARSE_CONTRACT,
  SPARSE_DOCUMENT_MODEL,
  SPARSE_MAX_INPUT_TOKENS,
} from "../domain/sparse.js"
import { errorText, formatError, rootMessage } from "../lib/errors/error-format.js"
import { isPlatformReason } from "../lib/errors/platform-error.js"
import { classifyFiles, parserForFile } from "../lib/indexable-files.js"
import { isTooBroad } from "../lib/project-directory.js"
import { buildExtensionRegistry } from "../lib/registry.js"
import { chunkTokenLimit } from "../lib/token-count.js"

/** Use case: check everything pix needs to run, without changing anything. */
export class CheckSetup extends Context.Service<
  CheckSetup,
  {
    /** Checks that do not apply, such as one for a reranker that is off, are left out. */
    readonly check: Effect.Effect<readonly SetupCheck[]>
  }
>()("CheckSetup") {}

type Finding = Omit<SetupCheck, "id">

const ok = (message: string): Finding => ({ state: "ok", message })
const warning = (message: string, next: string): Finding => ({ state: "warning", message, next })
const problem = (message: string, next: string): Finding => ({ state: "problem", message, next })

const UPDATE_PIX = "npm install --global @lucas-bur/pix"
const ACCESS = "Give your user read and write access to it"
const FIX_ALIASES =
  "Fix the file or delete it. In a linked worktree it can be that of the main checkout"

/** First line of an error, because the advice in further lines has a place of its own. */
const describeError = (error: unknown) => errorText(formatError(error)).split("\n")[0]!

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`

const settingsOf = (settings: Result.Result<Config, AllConfigErrors>): Config | undefined =>
  Result.match(settings, {
    onSuccess: (config) => config,
    onFailure: (error) => (error._tag === "ConfigNotFoundError" ? DEFAULT_CONFIG : undefined),
  })

/** Models that pix runs itself with these settings. */
const managedModels = (config: Config | undefined): readonly string[] => {
  if (!config) return [SPARSE_DOCUMENT_MODEL]
  const { model, llamaServer } = config.embedder
  const reranker = activeReranker(config)
  return [
    SPARSE_DOCUMENT_MODEL,
    ...(managesDense(model, llamaServer) ? [model] : []),
    ...(reranker && managesReranker(reranker) ? [RERANKER_MODEL] : []),
  ]
}

const describeIndex = (index: IndexInspection, config: Config | undefined): Finding => {
  const updates = (reason: string) =>
    warning(`${reason}. The next query updates it first, which can take minutes`, "pix index")
  const newer = warning("A newer pix version wrote the index", UPDATE_PIX)
  const older = updates("An older pix version wrote the index")
  if (index.layout !== "current") return index.layout === "newer" ? newer : older
  const { meta, sparseContract, lacksBase } = index
  if (meta.contentVersion > INDEX_CONTENT_VERSION) return newer
  if (meta.contentVersion < INDEX_CONTENT_VERSION) return older
  if (lacksBase)
    return updates("The index of this worktree misses .pix/base.db with its other chunks")
  if (config) {
    const { embedder, chunkTokens } = config
    const { dimensions, maxInputTokens } = embedder.llamaServer
    const contract = {
      model: denseModelIdentity(embedder),
      dims: dimensions,
      chunkTokens: chunkTokenLimit(chunkTokens, maxInputTokens, SPARSE_MAX_INPUT_TOKENS),
      sparseContract: SPARSE_CONTRACT,
    }
    const model = denseModelName(meta.model)
    if (!fitsContract({ meta, sparseContract }, contract))
      return updates(
        model === embedder.model
          ? "The settings of the models or chunks changed since the index was built"
          : `The index was built with ${model}, but the settings select ${embedder.model}`,
      )
  }
  const time = DateTime.formatLocal(DateTime.makeUnsafe(meta.lastIndex), {
    dateStyle: "medium",
    timeStyle: "short",
  })
  return ok(`It is intact and was last refreshed on ${time}`)
}

type ReadIndex = Effect.Effect<Option.Option<IndexInspection>, StoreError>

const checkIndex = (index: ReadIndex, config: Config | undefined) =>
  Effect.match(index, {
    onSuccess: Option.match({
      onNone: () => ok("There is none yet. The next query creates it"),
      onSome: (inspection) => describeIndex(inspection, config),
    }),
    onFailure: ({ message }) => problem(message, "Delete .pix/index.db, then run pix index"),
  })

/** Files that a user may expect to find. Other file types are never part of an index. */
const checkSkippedFiles = (index: ReadIndex) =>
  Effect.gen(function* () {
    const inspection = Option.getOrUndefined(yield* index)
    if (inspection?.layout !== "current") return undefined
    const count = (kind: IndexDiagnostic["kind"]) =>
      inspection.meta.diagnostics.filter(
        (entry) => entry.kind === kind && entry.message !== UNKNOWN_FILE_TYPE,
      ).length
    const secrets = count("skipped-secret")
    const others = count("skipped-file")
    if (secrets + others === 0) return undefined
    const reasons = [
      ...(secrets > 0 ? [`${secrets} with a private key or access token`] : []),
      ...(others > 0 ? [`${others} too large or not readable`] : []),
    ]
    return warning(
      `The index leaves out ${plural(secrets + others, "file")}: ${reasons.join(", ")}`,
      "pix status names them and the reason",
    )
  }).pipe(Effect.catch(() => Effect.undefined))

const make = Effect.gen(function* () {
  const configStore = yield* ConfigStore
  const aliasStore = yield* QueryAliasStore
  const projects = yield* ProjectRegistry
  const scanner = yield* Scanner
  const modelServer = yield* ModelServer
  const inspector = yield* SetupInspector

  const checkRuntime = Effect.map(inspector.runtime, ({ node, minimumNode, failures }) => {
    if (failures.length > 0)
      return problem(
        `Native modules of pix do not load. ${failures.join("; ")}`,
        `Install pix again on a supported system: ${UPDATE_PIX}`,
      )
    return node.localeCompare(minimumNode, undefined, { numeric: true }) < 0
      ? warning(
          `Pix needs Node.js ${minimumNode} or later and runs on ${node}`,
          `Install Node.js ${minimumNode} or later`,
        )
      : ok(`Node.js ${node}, and the native modules load`)
  })

  const checkSettings = (settings: Result.Result<Config, AllConfigErrors>, isProject: boolean) =>
    Effect.gen(function* () {
      const exists = yield* configStore.configExists
      if (Result.isSuccess(settings))
        return ok(
          exists ? ".pix/config.json is valid" : "This worktree uses those of the main checkout",
        )
      if (!isProject)
        return warning(
          `${process.cwd()} is not a project, so pix does not index it`,
          "Run pix in a project, or name one with -C DIRECTORY",
        )
      if (settings.failure._tag === "ConfigNotFoundError")
        return ok("The defaults apply, because there is no .pix/config.json")
      if (settings.failure._tag === "ConfigError")
        return problem(describeError(settings.failure), ACCESS)
      return problem(
        describeError(settings.failure),
        `Fix .pix/config.json${exists ? "" : " in the main checkout"}, or delete it to start with the defaults`,
      )
    })

  /** Why the projects of an alias cannot be searched. */
  const brokenRoots = ({ options }: QueryAlias) =>
    Effect.gen(function* () {
      const roots = options.roots ?? []
      const found = yield* Effect.forEach(roots, (root) => projects.resolve(root, process.cwd()))
      return roots.length > 0 && found.flat().length === 0
        ? `There is no Git repository in ${roots.join(", ")}`
        : undefined
    }).pipe(Effect.catch((error) => Effect.succeed(describeError(error))))

  const checkAliases = Effect.gen(function* () {
    const aliases = yield* aliasStore.list
    if (aliases.length === 0) return undefined
    const broken = (yield* Effect.forEach(aliases, (alias) =>
      Effect.map(brokenRoots(alias), (reason) => ({ name: alias.name, reason })),
    )).filter(({ reason }) => reason !== undefined)
    if (broken.length === 0) return ok(aliases.map(({ name }) => name).join(", "))
    const report = broken.some(({ name }) => name === DEFAULT_ALIAS) ? problem : warning
    return report(
      `Queries with these aliases fail. ${broken.map(({ name, reason }) => `${name}: ${reason}`).join("; ")}`,
      "Save them again with pix alias add NAME --root DIRECTORY, or remove them with pix alias remove NAME",
    )
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed(
        problem(
          `Every query fails, because pix cannot read .pix/aliases.json: ${rootMessage(error).split("\n")[0]}`,
          isPlatformReason(error.cause, "PermissionDenied") ? ACCESS : FIX_ALIASES,
        ),
      ),
    ),
  )

  const checkProjectDirectory = Effect.map(
    inspector.projectDirectory,
    Option.match({
      onNone: () => ok("Pix can write its index to .pix"),
      onSome: (failure) => problem(`Pix cannot write its index. ${failure}`, ACCESS),
    }),
  )

  /** Parsers that the files of the project need, and how many files need each of them. */
  const findNeededParsers = (config: Config) =>
    Effect.gen(function* () {
      const registry = buildExtensionRegistry(config.skipExtensions)
      const { files } = yield* scanner.scanFiles(config.ignoredPaths, config.ignoreGitignore)
      const { knownFiles } = classifyFiles(
        files,
        registry,
        new Set(config.skipExtensions),
        config.maxFileBytes,
      )
      return countNeededParsers(
        knownFiles.map(({ path }) => ({ parser: parserForFile(path, registry) })),
      )
    })

  const checkParsers = (config: Config) =>
    Effect.gen(function* () {
      const needed = yield* findNeededParsers(config)
      if (needed.length === 0) return ok("No file of this project needs one")
      const states = yield* inspector.parsers(needed.map(({ parser }) => parser))
      const inState = (state: string) => needed.filter(({ parser }) => states.get(parser) === state)
      const names = (parsers: readonly { readonly parser: ParserName }[]) =>
        parsers.map(({ parser }) => parser).join(" ")
      const crashing = inState("crashing")
      if (crashing.length > 0)
        return problem(
          `Pix crashes when it loads these damaged parsers: ${names(crashing)}`,
          `pix parser remove ${names(crashing)}, then pix parser add ${names(crashing)}`,
        )
      const unusable = [...inState("missing"), ...inState("broken")]
      if (unusable.length === 0) return ok(`${names(needed)} installed, as this project needs`)
      return warning(
        `Pix splits these files along lines, because their parser is not installed or does not load: ${unusable.map(({ parser, files }) => `${files} ${parser}`).join(", ")}`,
        `pix parser add ${names(unusable)}`,
      )
    })

  const checkLlamaServer = Effect.map(
    Effect.result(inspector.llamaServer),
    Result.match({
      onFailure: ({ message }) => {
        const [reason, advice] = message.split(". ")
        return problem(reason!, advice ?? "Install llama.cpp, so that llama-server is on PATH")
      },
      onSuccess: Option.match({
        onNone: () => ok("Not installed yet. The next query downloads it"),
        onSome: ({ path, isPortable, version, failure }) => {
          if (failure === undefined) return ok(`${path}${version ? `, version ${version}` : ""}`)
          return problem(
            `${path} does not start: ${failure}`,
            isPortable
              ? "Delete its directory, so that pix downloads it again. On Linux it needs glibc 2.34 and libgomp1"
              : "Repair this installation, or take it off PATH so that pix downloads llama.cpp",
          )
        },
      }),
    }),
  )

  const checkManagedModel = (name: string) =>
    Effect.map(
      inspector.model(name),
      Option.match({
        onNone: () =>
          problem(
            `Pix has no preset for ${name} and cannot run it`,
            `Select a preset with pix config --model ${DEFAULT_LLAMA_EMBEDDING_MODEL}, or your own server with --server-url`,
          ),
        onSome: ({ damaged, needsDownload }) => {
          if (damaged.length > 0)
            return problem(
              `The content of ${damaged.join(" and ")} is wrong`,
              "Delete the file. The next query downloads it again",
            )
          return ok(
            needsDownload
              ? `${name} is not complete yet. The next query downloads it`
              : `${name} is downloaded and intact`,
          )
        },
      }),
    )

  const checkDense = ({ model, llamaServer }: Config["embedder"]) =>
    managesDense(model, llamaServer)
      ? checkManagedModel(model)
      : Effect.match(inspector.servedModel(llamaServer.url, model), {
          onSuccess: () => ok(`Your server at ${llamaServer.url} offers ${model}`),
          onFailure: (error) =>
            problem(
              describeError(error),
              `Start your server, or let pix run a model with pix config --model ${LLAMA_EMBEDDING_PRESETS.has(model) ? model : DEFAULT_LLAMA_EMBEDDING_MODEL}`,
            ),
        })

  const checkReranker = (reranker: NonNullable<Config["reranker"]>) =>
    managesReranker(reranker)
      ? checkManagedModel(RERANKER_MODEL)
      : Effect.match(inspector.server(reranker.url), {
          onSuccess: () => ok(`Your server at ${reranker.url} is ready`),
          onFailure: (error) =>
            problem(
              describeError(error),
              "Start your server, or switch the reranker off with pix config --reranker off",
            ),
        })

  const checkModelServer = Effect.map(modelServer.status, (status) =>
    ok(
      status === null
        ? "Not running. Pix starts it when a command needs a model, unless PIX_KEEP_ALIVE is 0"
        : `Running as process ${status.pid} with ${plural(status.models.length, "model")} loaded`,
    ),
  )

  /** The directory is only read once everything is downloaded. */
  const checkModelDirectory = (models: readonly string[]) =>
    Effect.gen(function* () {
      const { path, failure } = yield* inspector.modelDirectory
      if (failure === undefined) return ok(path)
      const inspections = yield* Effect.forEach(models, inspector.model)
      const server = yield* Effect.option(inspector.llamaServer)
      const needsDownload =
        inspections.some(Option.exists((inspection) => inspection.needsDownload)) ||
        Option.exists(server, Option.isNone)
      const next = `${ACCESS}, or select another directory with PIX_MODEL_DIR`
      return needsDownload
        ? problem(`Pix cannot download what is missing. ${failure}`, next)
        : warning(
            `Pix cannot start its background model server, so every command loads the models again. ${failure}`,
            next,
          )
    })

  const checkEmbeddingCache = Effect.match(inspector.embeddingCache, {
    onSuccess: Option.match({
      onNone: () => ok("Switched off with PIX_EMBEDDING_CACHE=off"),
      onSome: (path) => ok(path),
    }),
    onFailure: ({ message, path }) =>
      warning(
        `Pix may compute known embeddings again, because it cannot read the cache: ${message}`,
        `Delete ${path}. Pix creates it again`,
      ),
  })

  const checkOtherDirectories = Effect.map(inspector.otherDirectories, (directories) => {
    const failures = directories.flatMap(({ failure }) => (failure === undefined ? [] : [failure]))
    return failures.length === 0
      ? ok("Pix can write its parsers, cache, project list, and query log")
      : warning(
          `Pix cannot save all data that projects share. ${[...new Set(failures)].join("; ")}`,
          ACCESS,
        )
  })

  const checkLocalConnections = Effect.match(inspector.localConnections, {
    onSuccess: () => ok("Pix reaches servers on 127.0.0.1"),
    onFailure: ({ message }) =>
      problem(
        `Pix does not reach its model servers on 127.0.0.1: ${message}`,
        "If you use a proxy, set NO_PROXY=127.0.0.1,localhost. Otherwise check the firewall",
      ),
  })

  /** Report a check that crashes like any other result, so that it does not hide the others. */
  const report = (id: SetupCheckId, finding: Effect.Effect<Finding | undefined>) =>
    finding.pipe(
      Effect.catchDefect((defect) =>
        Effect.succeed(
          warning(
            `This check failed: ${describeError(defect)}`,
            "Report it at https://github.com/Lucas-Bur/pix/issues",
          ),
        ),
      ),
      Effect.map((found): readonly SetupCheck[] => (found ? [{ id, ...found }] : [])),
    )

  /** Checks of the current directory, which make no sense outside of a project. */
  const checkProject = (config: Config | undefined, canLoadParsers: boolean) =>
    Effect.gen(function* () {
      const index = yield* Effect.cached(inspector.index)
      const parsers = canLoadParsers
        ? checkParsers(config ?? DEFAULT_CONFIG)
        : Effect.succeed(
            warning(
              "Not checked, because the native modules of pix do not load",
              "Install pix again and run pix doctor",
            ),
          )
      const checks = [
        report("project-directory", checkProjectDirectory),
        report("index", checkIndex(index, config)),
        report("skipped-files", checkSkippedFiles(index)),
        report("parsers", parsers),
      ]
      return (yield* Effect.all(checks, { concurrency: "unbounded" })).flat()
    })

  const checkModels = (config: Config | undefined) => {
    const reranker = config && activeReranker(config)
    const unknownSettings = Effect.succeed(
      warning(
        "Not checked, because the settings are invalid",
        "Fix the settings and run pix doctor",
      ),
    )
    return [
      report("dense-model", config ? checkDense(config.embedder) : unknownSettings),
      report("sparse-model", checkManagedModel(SPARSE_DOCUMENT_MODEL)),
      report("reranker", reranker ? checkReranker(reranker) : Effect.undefined),
    ]
  }

  const check = Effect.gen(function* () {
    const settings = yield* Effect.result(configStore.readConfig)
    const config = settingsOf(settings)
    const isProject = !isTooBroad(process.cwd()) || (yield* configStore.configExists)
    const runtime = yield* report("runtime", checkRuntime)
    const canLoadParsers = runtime.every(({ state }) => state !== "problem")
    const checks = yield* Effect.all(
      [
        report("settings", checkSettings(settings, isProject)),
        report("aliases", checkAliases),
        isProject ? checkProject(config, canLoadParsers) : Effect.succeed([]),
        report("llama-server", checkLlamaServer),
        ...checkModels(config),
        report("model-server", checkModelServer),
        report("model-directory", checkModelDirectory(managedModels(config))),
        report("embedding-cache", checkEmbeddingCache),
        report("user-directories", checkOtherDirectories),
        report("local-connections", checkLocalConnections),
      ],
      { concurrency: "unbounded" },
    )
    return [...runtime, ...checks.flat()]
  })

  return { check } as const
})

export const CheckSetupLive = Layer.effect(CheckSetup, make)
