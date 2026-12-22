import { Effect, Option, Path } from "effect"
import { FileSystem } from "effect/FileSystem"

/** Location of a project inside a linked Git worktree. */
export interface LinkedWorktree {
  /** Git directory shared by all checkouts of the repository. */
  readonly commonDirectory: string
  /** The project inside its worktree with `/` separators. Empty for the worktree root. */
  readonly projectPath: string
  /** The same project in the main checkout. Missing for bare repositories. */
  readonly mainProject: string | undefined
}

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
    let root = directory
    while (!(yield* fs.exists(path.join(root, ".git")))) {
      const parent = path.dirname(root)
      if (parent === root) return Option.none()
      root = parent
    }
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
