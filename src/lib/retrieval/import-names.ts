import { posix } from "node:path"

import type { FileModule, ImportNameIndex, ModuleImport } from "../../domain/import-names.js"
import type { RankedFile } from "../../domain/ports.js"
import { splitIdentifier } from "../parsing/split-identifier.js"
import { buildBm25Index, rankBm25 } from "./bm25.js"

/** A file of the project with its imports. */
interface ModuleFile {
  readonly file: string
  readonly module: FileModule
}

/** Paths that an import can mean. */
interface Project {
  readonly files: ReadonlySet<string>
  /** Directory of each package by its name. */
  readonly packages: ReadonlyMap<string, string>
}

/** An imported file and the names it is imported under. */
type Target = readonly [file: string, names: readonly string[]]

/** Source directory that contains a file: `apps/web/src/` for `apps/web/src/a/b.ts`. */
const sourceRoot = (file: string): string => /^(?:.*?\/)??src\//u.exec(file)?.[0] ?? "src/"

/** Imports of components always name the extension. */
const COMPONENT_EXTENSION = /\.(?:vue|svelte)$/u
const SCRIPT_EXTENSION = /\.[cm]?[jt]sx?$/u
const SCRIPT_ENDINGS =
  " .ts .tsx .mts .cts .js .jsx .mjs .cjs /index.ts /index.tsx /index.js".split(" ")

const scriptPaths = (file: string, from: string, { packages }: Project): readonly string[] => {
  // `.`, `../`, and `@/` name a directory, never a file next to it.
  const index = /(?:^|\/)\.{0,2}$/u.test(from) ? "index" : ""
  if (from.startsWith(".")) return [posix.join(posix.dirname(file), from, index)]
  if (/^[~@]\//u.test(from)) return [posix.join(sourceRoot(file), from.slice(2), index)]
  const name = from
    .split("/")
    .slice(0, from.startsWith("@") ? 2 : 1)
    .join("/")
  const directory = packages.get(name)
  if (directory === undefined) return []
  const path = from.slice(name.length + 1)
  return path === ""
    ? [posix.join(directory, "src/index")]
    : [posix.join(directory, "src", path), posix.join(directory, path)]
}

const scriptTargets = (
  file: string,
  { from, names }: ModuleImport,
  project: Project,
): readonly Target[] => {
  const target = scriptPaths(file, from, project)
    // TypeScript sources import `./x.ts` as `./x.js`.
    .flatMap((path) => [path, path.replace(SCRIPT_EXTENSION, "")])
    .flatMap((path) =>
      COMPONENT_EXTENSION.test(path) ? [path] : SCRIPT_ENDINGS.map((ending) => `${path}${ending}`),
    )
    .find((path) => project.files.has(path))
  return target === undefined ? [] : [[target, names]]
}

const pythonTargets = (
  file: string,
  { from, names, aliases = [] }: ModuleImport,
  { files }: Project,
): readonly Target[] => {
  const dots = /^\.*/u.exec(from)![0].length
  const roots =
    dots === 0 ? ["", "src"] : [posix.join(posix.dirname(file), ...Array(dots - 1).fill(".."))]
  // Python prefers a package to a module of the same name.
  const find = (path: string) =>
    [posix.join(path, "__init__.py"), `${path}.py`].find((candidate) => files.has(candidate))
  return roots.flatMap((root) => {
    const path = posix.join(root, from.slice(dots).replaceAll(".", "/"))
    const module = find(path)
    return [
      ...(module === undefined ? [] : [[module, [...names, ...aliases]] as const]),
      // `from package import module` names a file as well.
      ...names.flatMap((name) => {
        const submodule = find(posix.join(path, name))
        return submodule === undefined ? [] : [[submodule, [name]] as const]
      }),
    ]
  })
}

const rustTargets = (
  file: string,
  { from, names }: ModuleImport,
  { files }: Project,
): readonly Target[] => {
  const directory = posix.dirname(file)
  const stem = posix.basename(file, ".rs")
  const own = ["main", "lib", "mod"].includes(stem) ? directory : posix.join(directory, stem)
  const [start, ...path] = from.split("::")
  let base = start === "crate" ? sourceRoot(file) : own
  if (start === "super") base = posix.dirname(base)
  while (path[0] === "super") {
    base = posix.dirname(base)
    path.shift()
  }
  // The end of a path names items inside of the file, so the longest match is the file.
  for (let length = path.length; length > 0; length--) {
    const module = posix.join(base, ...path.slice(0, length))
    const target = [`${module}.rs`, `${module}/mod.rs`].find((candidate) => files.has(candidate))
    if (target !== undefined) return [[target, names]]
  }
  return []
}

const targetsOf = (file: string): typeof scriptTargets =>
  file.endsWith(".py") ? pythonTargets : file.endsWith(".rs") ? rustTargets : scriptTargets

/**
 * Collect the names under which files of the project import each other. Imports are matched to
 * files again for every index, because a new or deleted file can change what the imports of others
 * mean.
 */
export const buildImportNameIndex = (modules: readonly ModuleFile[]): ImportNameIndex => {
  const project: Project = {
    files: new Set(modules.map(({ file }) => file)),
    packages: new Map(
      modules.flatMap(({ file, module: { packageName } }) =>
        packageName === undefined ? [] : [[packageName, posix.dirname(file)]],
      ),
    ),
  }
  const words = new Map<string, string[]>()
  for (const { file, module } of modules) {
    const resolve = targetsOf(file)
    for (const [target, names] of module.imports.flatMap((entry) => resolve(file, entry, project)))
      if (target !== file) {
        const known = words.get(target) ?? []
        known.push(...names.flatMap(splitIdentifier))
        words.set(target, known)
      }
  }
  return {
    files: [...words.keys()],
    names: buildBm25Index(
      Array.from(words.values(), (list, index) => ({ index, text: list.join(" ") })),
    ),
  }
}

/** Rank files by how well the names under which others import them match a query. */
export const rankImportNames = (
  query: string,
  { files, names }: ImportNameIndex,
): readonly RankedFile[] =>
  rankBm25([...new Set(splitIdentifier(query))].join(" "), names).map(({ chunkIndex, score }) => ({
    file: files[chunkIndex]!,
    score,
  }))
