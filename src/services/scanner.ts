import { NodePath } from "@effect/platform-node"
import { Effect, Layer, Option, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import ignore from "ignore"

import type { ScanResult, ScannedFile, SkippedEntry } from "../domain/ports.js"
import { Scanner } from "../domain/ports.js"
import type { ExcludedRepositories } from "../domain/repositories.js"
import { getFilename } from "../lib/config/extension.js"
import { computeRelative, gitExcludeFile, isIgnored, type IgnoreScope } from "./git-ignore.js"

/** Bounds the search for repositories in a large ignored directory such as a cache. */
const MAX_REPOSITORY_CANDIDATES = 200

const make = Effect.gen(function* () {
  const fs = yield* FileSystem

  const readFileWithSkip = (
    path: string,
    mkReason: (error: unknown) => string,
  ): Effect.Effect<{ content: string; skipped: SkippedEntry | null }, never> =>
    fs.readFileString(path).pipe(
      Effect.map((content) => ({ content, skipped: null })),
      Effect.catch((error) =>
        Effect.succeed({
          content: "",
          skipped: { path, reason: mkReason(error) } satisfies SkippedEntry,
        }),
      ),
    )

  const readDirectoryWithSkip = (
    dir: string,
  ): Effect.Effect<{ entries: string[]; skipped: SkippedEntry | null }, never> =>
    fs.readDirectory(dir).pipe(
      Effect.map((entries) => ({ entries, skipped: null })),
      Effect.catch((error) =>
        Effect.succeed<{ entries: string[]; skipped: SkippedEntry }>({
          entries: [],
          skipped: {
            path: dir,
            reason: `Could not read directory: ${String(error)}`,
          },
        }),
      ),
    )

  const statWithSkip = (fullPath: string) =>
    // Like Git, pix does not follow symbolic links. They could lead back into the project.
    fs.lstat(fullPath).pipe(
      Effect.map((info) => ({ info, skipped: null })),
      Effect.catch((error) =>
        Effect.succeed({
          info: null,
          skipped: {
            path: fullPath,
            reason: `Could not stat: ${String(error)}`,
          } satisfies SkippedEntry,
        }),
      ),
    )

  /**
   * Repositories at or directly inside an ignored directory. Linked worktrees do not count: their
   * .git is a file.
   */
  const findRepositories = (directory: string): Effect.Effect<ExcludedRepositories | null> =>
    Effect.gen(function* () {
      const isRepository = (path: string) =>
        fs.stat(`${path}/.git`).pipe(
          Effect.map(({ type }) => type === "Directory"),
          Effect.orElseSucceed(() => false),
        )
      if (yield* isRepository(directory)) {
        const end = directory.lastIndexOf("/")
        return { directory: directory.slice(0, end), names: [directory.slice(end + 1)] }
      }
      const { entries } = yield* readDirectoryWithSkip(directory)
      const names = yield* Effect.filter(
        entries.slice(0, MAX_REPOSITORY_CANDIDATES),
        (entry) => isRepository(`${directory}/${entry}`),
        { concurrency: 16 },
      )
      return names.length > 0 ? { directory, names } : null
    })

  /** Whether a file starts with `#!`. Only files without an extension need this look inside. */
  const startsLikeScript = (path: string) =>
    fs.stream(path, { bytesToRead: 2 }).pipe(
      Stream.decodeText(),
      Stream.mkString,
      Effect.map((start) => start === "#!"),
      Effect.orElseSucceed(() => false),
    )

  const loadIgnoreFile = (
    filePath: string,
    ig: ReturnType<typeof ignore>,
    skipped: SkippedEntry[],
  ): Effect.Effect<void, never> =>
    Effect.gen(function* () {
      const result = yield* readFileWithSkip(
        filePath,
        (error) => `Could not read ignore file: ${String(error)}`,
      )
      if (result.skipped) skipped.push(result.skipped)
      if (result.content.trim()) {
        ig.add(result.content.split("\n"))
      }
    })

  const loadGitignoreRules = (
    ignoredPaths: readonly string[],
  ): Effect.Effect<{ ig: ReturnType<typeof ignore>; skipped: SkippedEntry[] }, never> => {
    const ig = ignore()
    const skipped: SkippedEntry[] = []

    if (ignoredPaths.length > 0) {
      ig.add(ignoredPaths)
    }

    return Effect.succeed({ ig, skipped })
  }

  const loadGitignoreRulesWithFiles = (
    ignoredPaths: readonly string[],
    cwd: string,
  ): Effect.Effect<{ ig: ReturnType<typeof ignore>; skipped: SkippedEntry[] }, never> =>
    Effect.gen(function* () {
      const ig = ignore()
      const skipped: SkippedEntry[] = []

      if (ignoredPaths.length > 0) {
        ig.add(ignoredPaths)
      }

      const gitignorePath = `${cwd}/.gitignore`
      const gitignoreExists = yield* fs
        .exists(gitignorePath)
        .pipe(Effect.orElseSucceed(() => false))
      if (gitignoreExists) {
        yield* loadIgnoreFile(gitignorePath, ig, skipped)
      }

      const excludePath = yield* gitExcludeFile(cwd).pipe(
        Effect.provideService(FileSystem, fs),
        Effect.provide(NodePath.layer),
      )
      const excludeExists = yield* fs.exists(excludePath).pipe(Effect.orElseSucceed(() => false))
      if (excludeExists) {
        yield* loadIgnoreFile(excludePath, ig, skipped)
      }

      return { ig, skipped }
    })

  const processEntry = (
    entry: string,
    dir: string,
    scopes: readonly IgnoreScope[],
    cwd: string,
  ): Effect.Effect<
    | {
        files: ScannedFile[]
        skipped: SkippedEntry[]
        recurse?: false
        ignoredDirectory?: string
      }
    | { files: ScannedFile[]; skipped: SkippedEntry[]; recurse: true },
    never
  > =>
    Effect.gen(function* () {
      const fullPath = `${dir}/${entry}`
      const statResult = yield* statWithSkip(fullPath)

      if (statResult.skipped) {
        return { files: [], skipped: [statResult.skipped] }
      }
      if (!statResult.info) {
        return { files: [], skipped: [] }
      }

      const info = statResult.info

      if (info.type === "Directory") {
        const relativeDir = computeRelative(fullPath, cwd)
        if (isIgnored(fullPath, true, scopes)) {
          return {
            files: [],
            skipped: [{ path: fullPath, reason: `Ignored by config pattern: ${relativeDir}` }],
            ignoredDirectory: fullPath,
          }
        }
        return { files: [], skipped: [], recurse: true as const }
      }

      if (info.type === "File") {
        const relativePath = computeRelative(fullPath, cwd)
        if (isIgnored(fullPath, false, scopes)) {
          return {
            files: [],
            skipped: [{ path: fullPath, reason: `Ignored by config pattern: ${relativePath}` }],
          }
        }
        const isScript = !getFilename(entry).includes(".") && (yield* startsLikeScript(fullPath))
        return {
          files: [
            {
              path: fullPath,
              mtimeMs: Option.match(info.mtime, {
                onNone: () => 0,
                onSome: (mtime) => mtime.getTime(),
              }),
              size: Number(info.size),
              ...(isScript && { isScript }),
            },
          ],
          skipped: [],
        }
      }

      return {
        files: [],
        skipped: [{ path: fullPath, reason: `Not a regular file: ${info.type}` }],
      }
    })

  const walk = (
    dir: string,
    scopes: readonly IgnoreScope[],
    cwd: string,
    loadNestedGitignores: boolean,
    ignoredDirectories: string[],
  ): Effect.Effect<{ files: ScannedFile[]; skipped: SkippedEntry[] }, never> =>
    Effect.gen(function* () {
      let activeScopes = scopes
      const skipped: SkippedEntry[] = []

      if (loadNestedGitignores && dir !== cwd) {
        const gitignorePath = `${dir}/.gitignore`
        const gitignoreExists = yield* fs
          .exists(gitignorePath)
          .pipe(Effect.orElseSucceed(() => false))

        if (gitignoreExists) {
          const matcher = ignore()
          yield* loadIgnoreFile(gitignorePath, matcher, skipped)
          activeScopes = [...scopes, { directory: dir, matcher }]
        }
      }

      const result = yield* readDirectoryWithSkip(dir)

      let files: ScannedFile[] = []
      if (result.skipped) skipped.push(result.skipped)

      for (const entry of result.entries) {
        const entryResult = yield* processEntry(entry, dir, activeScopes, cwd)
        files.push(...entryResult.files)
        skipped.push(...entryResult.skipped)

        if (!entryResult.recurse && entryResult.ignoredDirectory !== undefined) {
          ignoredDirectories.push(entryResult.ignoredDirectory)
        }
        if (entryResult.recurse) {
          const sub = yield* walk(
            `${dir}/${entry}`,
            activeScopes,
            cwd,
            loadNestedGitignores,
            ignoredDirectories,
          )
          files.push(...sub.files)
          skipped.push(...sub.skipped)
        }
      }

      return { files, skipped }
    })

  const scanFiles = (
    ignoredPaths: readonly string[],
    ignoreGitignore?: boolean,
  ): Effect.Effect<ScanResult, never> =>
    Effect.gen(function* () {
      const cwd = process.cwd()

      const { ig, skipped: ignoreSkipped } = yield* ignoreGitignore
        ? loadGitignoreRules(ignoredPaths)
        : loadGitignoreRulesWithFiles(ignoredPaths, cwd)

      const ignoredDirectories: string[] = []
      const { files, skipped: walkSkipped } = yield* walk(
        cwd,
        [{ directory: cwd, matcher: ig }],
        cwd,
        !ignoreGitignore,
        ignoredDirectories,
      )
      // The configured patterns name dependencies and build output, never code of the user.
      const configured = [{ directory: cwd, matcher: ignore().add([...ignoredPaths]) }]
      const repositories = yield* Effect.forEach(
        ignoredDirectories.filter((directory) => !isIgnored(directory, true, configured)),
        findRepositories,
        { concurrency: 8 },
      )

      const toProjectPath = <T extends { readonly path: string }>(entry: T): T => ({
        ...entry,
        path: computeRelative(entry.path, cwd),
      })
      return {
        files: files.map(toProjectPath),
        skipped: [...ignoreSkipped, ...walkSkipped].map(toProjectPath),
        excludedRepositories: repositories.filter((found) => found !== null),
      }
    })

  return { scanFiles } as const
})

export const ScannerLive = Layer.effect(Scanner, make)
