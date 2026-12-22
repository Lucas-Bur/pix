import { Effect, Option, Path } from "effect"
import { FileSystem } from "effect/FileSystem"
import ignore from "ignore"

import { findLinkedWorktree, findProjectRoot } from "./worktree.js"

/** Gitignore matcher whose patterns are relative to one directory. */
export type IgnoreScope = {
  readonly directory: string
  readonly matcher: ReturnType<typeof ignore>
}

export const computeRelative = (fullPath: string, cwd: string): string =>
  fullPath.startsWith(cwd) ? fullPath.slice(cwd.length + 1) : fullPath

/** Apply the scopes from the outermost to the innermost directory. The last match decides. */
export const isIgnored = (
  fullPath: string,
  isDirectory: boolean,
  scopes: readonly IgnoreScope[],
): boolean => {
  let ignored = false

  for (const scope of scopes) {
    const relativePath = computeRelative(fullPath, scope.directory).replaceAll("\\", "/")
    const result = scope.matcher.test(isDirectory ? `${relativePath}/` : relativePath)
    if (result.ignored) ignored = true
    if (result.unignored) ignored = false
  }

  return ignored
}

/** Exclude file of the repository at `root`, which all its worktrees share. */
export const gitExcludeFile = (root: string) =>
  Effect.map(findLinkedWorktree(root), (worktree) => {
    const gitDirectory = Option.match(worktree, {
      onNone: () => `${root}/.git`,
      onSome: ({ commonDirectory }) => commonDirectory,
    })
    return `${gitDirectory}/info/exclude`
  })

/** Whether the Git rules of `project` exclude a directory inside it. */
const isExcluded = (project: string, directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path.Path
    const readRules = (file: string) => Effect.orElseSucceed(fs.readFileString(file), () => "")
    const scopes: IgnoreScope[] = []
    const rootMatcher = ignore()
      .add(yield* readRules(path.join(project, ".gitignore")))
      .add(yield* readRules(yield* gitExcludeFile(project)))
    scopes.push({ directory: project, matcher: rootMatcher })

    let current = project
    for (const segment of path.relative(project, directory).split(path.sep)) {
      current = path.join(current, segment)
      if (isIgnored(current, true, scopes)) return true
      const matcher = ignore().add(yield* readRules(path.join(current, ".gitignore")))
      scopes.push({ directory: current, matcher })
    }
    return false
  })

/**
 * Project to search for a directory the user named. The project around it does not contain its
 * files when Git rules exclude the directory, so it becomes a project of its own.
 */
export const findSearchRoot = (directory: string) =>
  Effect.gen(function* () {
    const project = yield* findProjectRoot(directory)
    if (project === directory) return directory
    return (yield* isExcluded(project, directory)) ? directory : project
  })
