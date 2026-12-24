import { execFile } from "node:child_process"
import { mkdir, readdir, readFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"

import { Effect, Schema } from "effect"

import {
  type BenchmarkManifest,
  CorpusManifestSchema,
  type CorpusManifest,
  NeededFilesManifestSchema,
  type QuestionTypeManifest,
  QuestionTypeManifestSchema,
} from "./manifest.js"

const execFilePromise = promisify(execFile)
const CACHE_ROOT = path.resolve("benchmarks/.cache/repos")

const runGit = (args: readonly string[]): Effect.Effect<string, Error> =>
  Effect.tryPromise({
    try: () => execFilePromise("git", [...args], { maxBuffer: 64 * 1024 * 1024 }),
    catch: (cause) => new Error(`git ${args.join(" ")} failed`, { cause }),
  }).pipe(Effect.map((result) => result.stdout))

const fetchRevision = (destination: string, revision: string): Effect.Effect<string, Error> =>
  runGit(["-C", destination, "fetch", "--depth=1", "origin", revision]).pipe(
    Effect.catch(() =>
      runGit(["-C", destination, "fetch", "--all", "--tags", "--unshallow"]).pipe(
        Effect.catch(() => runGit(["-C", destination, "fetch", "--all", "--tags"])),
      ),
    ),
  )

/** Load and validate every manifest of a directory in deterministic filename order. */
const loadManifests = <A>(
  directory: string,
  schema: Schema.ConstraintDecoder<A>,
): Effect.Effect<readonly A[], Error> =>
  Effect.gen(function* () {
    const names = yield* Effect.tryPromise({
      try: () =>
        readdir(path.resolve(directory), { withFileTypes: true }).then((entries) =>
          entries
            .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
            .map((entry) => entry.name)
            .sort(),
        ),
      catch: (cause) => new Error("Could not list corpus manifests", { cause }),
    })
    return yield* Effect.forEach(names, (name) =>
      Effect.tryPromise({
        try: () => readFile(path.resolve(directory, name), "utf8"),
        catch: (cause) => new Error(`Could not read corpus manifest ${name}`, { cause }),
      }).pipe(
        Effect.flatMap((text) =>
          Effect.try({
            try: () => Schema.decodeUnknownSync(Schema.fromJsonString(schema))(text),
            catch: (cause) => new Error(`Invalid corpus manifest ${name}`, { cause }),
          }),
        ),
      ),
    )
  })

/** Load the manifests whose questions fit and validate the router. */
export const loadCorpusManifests = (): Effect.Effect<readonly CorpusManifest[], Error> =>
  loadManifests("benchmarks/corpus", CorpusManifestSchema)

/** Load the manifests that are only measured by question type. */
export const loadQuestionTypeManifests = (): Effect.Effect<
  readonly QuestionTypeManifest[],
  Error
> => loadManifests("benchmarks/corpus/question-types", QuestionTypeManifestSchema)

/** Load the questions about needed files. The fourth query form joins the other three. */
export const loadNeededFilesManifests = (): Effect.Effect<readonly BenchmarkManifest[], Error> =>
  Effect.map(
    loadManifests("benchmarks/corpus/needed-files", NeededFilesManifestSchema),
    (manifests) =>
      manifests.map((manifest) => ({
        ...manifest,
        questions: manifest.questions.map(({ id, type, queries, parts }) => ({
          id,
          category: type,
          difficulty: "medium",
          queries: {
            ...queries,
            agentTask: `${queries.naturalQuestion} ${queries.searchPhrase} \`${queries.identifier}\``,
          },
          groundTruth: parts.flat(),
          parts,
        })),
      })),
  )

/** Clone or refresh one benchmark repository and check out its pinned revision. */
export const prepareRepository = (manifest: BenchmarkManifest): Effect.Effect<string, Error> =>
  Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: () => mkdir(CACHE_ROOT, { recursive: true }),
      catch: (cause) => new Error("Could not create benchmark repository cache", { cause }),
    })
    const destination = path.join(CACHE_ROOT, manifest.id)
    const exists = yield* Effect.tryPromise({
      try: () => readFile(path.join(destination, ".git", "HEAD"), "utf8").then(() => true),
      catch: () => new Error("missing"),
    }).pipe(Effect.catch(() => Effect.succeed(false)))
    if (!exists) {
      yield* runGit([
        "clone",
        "--filter=blob:none",
        "--no-checkout",
        manifest.repository,
        destination,
      ])
    }
    yield* fetchRevision(destination, manifest.revision)
    yield* runGit(["-C", destination, "checkout", "--detach", manifest.revision])
    return destination
  })

/** List all files of a pinned Git checkout. */
export const listRepositoryFiles = (
  repositoryPath: string,
): Effect.Effect<readonly string[], Error> =>
  runGit(["-C", repositoryPath, "ls-files", "-z"]).pipe(
    Effect.map((output) => output.split("\0").filter((file) => file !== "")),
  )

/** List source files selected by a corpus manifest from the pinned Git checkout. */
export const listCorpusFiles = (
  repositoryPath: string,
  manifest: BenchmarkManifest,
): Effect.Effect<readonly string[], Error> =>
  listRepositoryFiles(repositoryPath).pipe(
    Effect.map((files) =>
      files
        .filter((file) => manifest.includeRoots.some((root) => file.startsWith(root)))
        .filter((file) => !manifest.excludePaths.some((excluded) => file.startsWith(excluded)))
        .filter((file) => manifest.extensions.some((extension) => file.endsWith(extension)))
        .sort(),
    ),
  )
