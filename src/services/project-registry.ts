import { Effect, Layer, Option, Path, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"

import { StoreError } from "../domain/errors.js"
import { ProjectRegistry } from "../domain/ports.js"
import { findProjects, RegisteredProjectSchema, type RegisteredProject } from "../domain/project.js"
import { StartDirectory } from "../domain/start-directory.js"
import { contentHash } from "../lib/content-hash.js"
import { projectRegistryDirectory } from "../lib/model-directory.js"
import { findSearchRoot } from "./git-ignore.js"
import { findCheckoutRoot, findLinkedWorktree, findRepository } from "./worktree.js"

const ProjectFile = Schema.fromJsonString(RegisteredProjectSchema)

/** One file per project, so processes that register different projects never overwrite each other. */
const make = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path.Path
    const fileFor = (root: string) => path.join(directory, `${contentHash(root).slice(0, 16)}.json`)

    const read = (file: string) =>
      Effect.flatMap(fs.readFileString(file), Schema.decodeEffect(ProjectFile)).pipe(Effect.option)

    const write = (project: RegisteredProject) =>
      Effect.gen(function* () {
        yield* fs.makeDirectory(directory, { recursive: true })
        const target = fileFor(project.root)
        const temporary = `${target}.${process.pid}`
        yield* fs.writeFileString(temporary, yield* Schema.encodeEffect(ProjectFile)(project))
        yield* fs.rename(temporary, target)
      })

    /** The entry of the current project, or a new one that is not written yet. */
    const current = Effect.gen(function* () {
      const root = process.cwd()
      const known = yield* read(fileFor(root))
      if (Option.isSome(known)) return { project: known.value, isNew: false }
      const git = yield* findRepository(root).pipe(
        Effect.provideService(FileSystem, fs),
        Effect.provideService(Path.Path, path),
      )
      return { project: { root, name: path.basename(root) || root, ...git }, isNew: true }
    })

    const checkoutOf = (directory: string) =>
      findCheckoutRoot(directory).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.provideService(FileSystem, fs),
        Effect.provideService(Path.Path, path),
      )

    const register = Effect.gen(function* () {
      const { project, isNew } = yield* current
      if (isNew) yield* write(project)
    }).pipe(Effect.ignore)

    const list = Effect.gen(function* () {
      const files = yield* fs.readDirectory(directory)
      const projects = yield* Effect.forEach(
        files.filter((file) => file.endsWith(".json")),
        (file) => read(path.join(directory, file)),
        { concurrency: 16 },
      )
      const existing = yield* Effect.filter(
        projects.flatMap(Option.toArray),
        ({ root }) => Effect.orElseSucceed(fs.exists(path.join(root, ".pix")), () => false),
        { concurrency: 16 },
      )
      return existing.sort(
        (left, right) =>
          left.name.localeCompare(right.name) ||
          Number(left.worktree) - Number(right.worktree) ||
          left.root.localeCompare(right.root),
      )
    }).pipe(Effect.orElseSucceed((): RegisteredProject[] => []))

    /**
     * Registered projects a name can mean. In a linked worktree, projects of its own repository are
     * searched in that worktree, because the main checkout can have other content.
     */
    const find = (name: string) =>
      Effect.gen(function* () {
        const matches = findProjects(yield* list, name)
        const own = yield* findLinkedWorktree(process.cwd())
        const match = matches[0]
        if (matches.length !== 1 || !match || match.worktree || Option.isNone(own)) return matches
        if (match.repository !== own.value.commonDirectory) return matches
        const place = path.relative(path.dirname(own.value.commonDirectory), match.root)
        const root = path.join((yield* checkoutOf(process.cwd())) ?? process.cwd(), place)
        return (yield* fs.exists(root)) ? [{ ...match, root, worktree: true }] : matches
      }).pipe(
        Effect.orElseSucceed((): readonly RegisteredProject[] => []),
        Effect.provideService(FileSystem, fs),
        Effect.provideService(Path.Path, path),
      )

    const rename = (name: string) =>
      Effect.gen(function* () {
        const { project } = yield* current
        const owner = (yield* list).find(
          (other) => other.name === name && other.root !== project.root,
        )
        if (owner) {
          return yield* new StoreError({
            message: `The name "${name}" is already used by ${owner.root}`,
          })
        }
        const renamed = { ...project, name }
        yield* write(renamed).pipe(
          Effect.mapError((cause) => new StoreError({ message: "save project name", cause })),
        )
        return renamed
      })

    const openDirectory = (directory: string) =>
      Effect.gen(function* () {
        const named = yield* fs.realPath(directory)
        const root = yield* findSearchRoot(named)
        return { root, directory: path.relative(root, named).replaceAll("\\", "/") }
      })

    const repositoriesIn = (directory: string) =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(directory))) return []
        const children = (yield* fs.readDirectory(directory)).sort()
        const repositories = yield* Effect.filter(
          children.map((child) => path.join(directory, child)),
          (child) => fs.exists(path.join(child, ".git")).pipe(Effect.orElseSucceed(() => false)),
          { concurrency: 16 },
        )
        return yield* Effect.forEach(repositories, openDirectory)
      })

    const resolve = (directoryOrName: string, base?: string) =>
      Effect.gen(function* () {
        const directory = path.resolve(base ?? (yield* StartDirectory), directoryOrName)
        if (/(^|[\\/])\*$/u.test(directoryOrName)) {
          return yield* repositoriesIn(path.dirname(directory))
        }
        const info = yield* Effect.option(fs.stat(directory))
        if (Option.isSome(info) && info.value.type === "Directory") {
          return [yield* openDirectory(directory)]
        }
        const matches = yield* find(directoryOrName)
        if (matches.length === 1) return [{ root: matches[0]!.root, directory: "" }]
        const names = [...new Set((yield* list).map(({ name }) => name))].join(", ")
        return yield* new StoreError({
          message:
            matches.length === 0
              ? `"${directoryOrName}" is neither a directory nor an indexed project. Indexed projects: ${names || "none"}.`
              : `Several projects are called "${directoryOrName}". Use the path of one of them: ${matches.map(({ root }) => root).join(", ")}`,
        })
      }).pipe(
        Effect.mapError((error) =>
          error._tag === "StoreError"
            ? error
            : new StoreError({ message: `Could not open ${directoryOrName}`, cause: error }),
        ),
        Effect.provideService(FileSystem, fs),
        Effect.provideService(Path.Path, path),
      )

    return { register, list, find, resolve, checkoutOf, rename } as const
  })

/** Registry adapter that keeps its files in `directory`. */
export const projectRegistryLayer = (directory: string) =>
  Layer.effect(ProjectRegistry, make(directory))

/** Production registry of the user. */
export const ProjectRegistryLive = Layer.unwrap(
  Effect.sync(() => projectRegistryLayer(projectRegistryDirectory())),
)
