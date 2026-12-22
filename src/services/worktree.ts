import { Effect, Option, Path } from "effect"
import { FileSystem } from "effect/FileSystem"

import { isPlatformReason } from "../lib/errors/platform-error.js"

/** Location of a project inside a Git repository. */
export interface RepositoryLocation {
  /** Git directory shared by all checkouts of the repository. */
  readonly commonDirectory: string
  /** The project inside its checkout with `/` separators. Empty for the checkout root. */
  readonly projectPath: string
}

/** Location of a project inside a linked Git worktree. */
export interface LinkedWorktree extends RepositoryLocation {
  /** The same project in the main checkout. Missing for bare repositories. */
  readonly mainProject: string | undefined
}

/** Closest directory at or above `directory` that contains `.git`. */
export const findCheckoutRoot = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path.Path
    let root = directory
    while (!(yield* fs.exists(path.join(root, ".git")))) {
      const parent = path.dirname(root)
      if (parent === root) return Option.none<string>()
      root = parent
    }
    return Option.some(root)
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))

/**
 * Find the linked worktree that contains `directory` by reading Git's own files, so pix does not
 * need the git executable. The main checkout and submodules return `None`.
 */
export const findLinkedWorktree = (
  directory: string,
): Effect.Effect<Option.Option<LinkedWorktree>, never, FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path.Path
    const root = yield* Effect.flatMap(findCheckoutRoot(directory), Effect.fromOption)
    // Fails for the main checkout, where .git is a directory.
    const pointer = yield* fs.readFileString(path.join(root, ".git"))
    const gitDirectory = /^gitdir: (.+)$/mu.exec(pointer)?.[1]?.trim()
    if (!gitDirectory) return Option.none()
    const worktreeDirectory = path.resolve(root, gitDirectory)
    // Only worktrees have this file, submodules do not.
    const common = yield* fs.readFileString(path.join(worktreeDirectory, "commondir"))
    const commonDirectory = path.resolve(worktreeDirectory, common.trim())
    const projectPath = path.relative(root, directory)
    return Option.some({
      commonDirectory,
      projectPath: projectPath.replaceAll("\\", "/"),
      mainProject:
        path.basename(commonDirectory) === ".git"
          ? path.join(path.dirname(commonDirectory), projectPath)
          : undefined,
    })
  }).pipe(Effect.orElseSucceed(() => Option.none()))

/**
 * Read a settings file of the project. A linked worktree without one uses that of the main
 * checkout.
 */
export const readSettingsFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    return yield* fs.readFileString(file).pipe(
      Effect.catchIf(
        (cause) => isPlatformReason(cause, "NotFound"),
        (cause) =>
          Effect.gen(function* () {
            const worktree = yield* findLinkedWorktree(process.cwd())
            const main = Option.getOrUndefined(worktree)?.mainProject
            return yield* main === undefined
              ? Effect.fail(cause)
              : fs.readFileString(`${main}/${file}`)
          }),
      ),
    )
  })

/** Find the main checkout that contains `directory`. Worktrees and submodules return `None`. */
export const findMainCheckout = (
  directory: string,
): Effect.Effect<Option.Option<RepositoryLocation>, never, FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path.Path
    const root = yield* Effect.flatMap(findCheckoutRoot(directory), Effect.fromOption)
    const commonDirectory = path.join(root, ".git")
    if ((yield* fs.stat(commonDirectory)).type !== "Directory") return Option.none()
    const projectPath = path.relative(root, directory).replaceAll("\\", "/")
    return Option.some({ commonDirectory, projectPath })
  }).pipe(Effect.orElseSucceed(() => Option.none()))

/** Git directory shared by all checkouts of the repository, and whether this is a worktree. */
export const findRepository = (directory: string) =>
  Effect.gen(function* () {
    const linked = yield* findLinkedWorktree(directory)
    if (Option.isSome(linked)) {
      return { repository: linked.value.commonDirectory, worktree: true }
    }
    const path = yield* Path.Path
    const root = yield* findCheckoutRoot(directory)
    return {
      repository: Option.isSome(root) ? path.join(root.value, ".git") : null,
      worktree: false,
    }
  })

/**
 * Find the project that contains `directory`: the closest directory with pix data, but never one
 * outside of the Git checkout. A new worktree has no data yet, so its main checkout decides.
 * Without a match, `directory` itself is the project.
 */
export const findProjectRoot = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path.Path
    const checkout = Option.getOrElse(yield* findCheckoutRoot(directory), () => directory)
    const candidates = [directory]
    while (candidates[candidates.length - 1] !== checkout) {
      candidates.push(path.dirname(candidates[candidates.length - 1]!))
    }
    const isProject = (root: string) =>
      Effect.gen(function* () {
        return (
          (yield* fs.exists(path.join(root, ".pix", "config.json"))) ||
          (yield* fs.exists(path.join(root, ".pix", "index.db")))
        )
      }).pipe(Effect.orElseSucceed(() => false))

    for (const candidate of candidates) if (yield* isProject(candidate)) return candidate
    const main = Option.getOrUndefined(yield* findLinkedWorktree(checkout))?.mainProject
    if (main === undefined) return directory
    for (const candidate of candidates) {
      if (yield* isProject(path.join(main, path.relative(checkout, candidate)))) return candidate
    }
    return directory
  })
