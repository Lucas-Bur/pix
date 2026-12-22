import { Effect, Layer, Option, Path, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"

import { StoreError } from "../domain/errors.js"
import { ProjectRegistry } from "../domain/ports.js"
import { RegisteredProjectSchema, type RegisteredProject } from "../domain/project.js"
import { contentHash } from "../lib/content-hash.js"
import { projectRegistryDirectory } from "../lib/model-directory.js"
import { findRepository } from "./worktree.js"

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

    return { register, list, rename } as const
  })

/** Registry adapter that keeps its files in `directory`. */
export const projectRegistryLayer = (directory: string) =>
  Layer.effect(ProjectRegistry, make(directory))

/** Production registry of the user. */
export const ProjectRegistryLive = Layer.unwrap(
  Effect.sync(() => projectRegistryLayer(projectRegistryDirectory())),
)
