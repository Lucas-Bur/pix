import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { NodeServices } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import { Effect, Exit, Layer } from "effect"

import { ProjectRegistry } from "../domain/ports.js"
import { StartDirectory } from "../domain/start-directory.js"
import { projectRegistryLayer } from "./project-registry.js"

/** Real directories, because the registry identifies the project by the process directory. */
const workspace = Effect.acquireRelease(
  Effect.sync(() => {
    const previous = process.cwd()
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pix-registry-")))
    return {
      previous,
      root,
      addProject: (name: string) => {
        mkdirSync(join(root, name, ".pix"), { recursive: true })
        return join(root, name)
      },
      inProject: <A, E>(
        directory: string,
        use: (registry: ProjectRegistry["Service"]) => Effect.Effect<A, E>,
      ) =>
        Effect.suspend(() => {
          process.chdir(directory)
          return Effect.flatMap(ProjectRegistry, use)
        }).pipe(
          Effect.provide(
            projectRegistryLayer(join(root, "registry")).pipe(Layer.provide(NodeServices.layer)),
          ),
        ),
    }
  }),
  ({ previous, root }) =>
    Effect.sync(() => {
      process.chdir(previous)
      rmSync(root, { recursive: true, force: true })
    }),
)

it.effect("registers projects once and hides removed ones", () =>
  Effect.gen(function* () {
    const { addProject, inProject } = yield* workspace
    const [b, a] = [addProject("b"), addProject("a")]
    mkdirSync(join(a, ".git"))
    expect(yield* inProject(a, (registry) => registry.list)).toEqual([])
    for (const directory of [b, a, a]) yield* inProject(directory, (registry) => registry.register)
    expect(yield* inProject(a, (registry) => registry.list)).toEqual([
      { root: a, name: "a", repository: join(a, ".git"), worktree: false },
      { root: b, name: "b", repository: null, worktree: false },
    ])
    rmSync(join(a, ".pix"), { recursive: true })
    const left = yield* inProject(b, (registry) => registry.list)
    expect(left.map(({ name }) => name)).toEqual(["b"])
  }).pipe(Effect.scoped),
)

it.effect("keeps a chosen name and rejects one that is in use", () =>
  Effect.gen(function* () {
    const { root, addProject, inProject } = yield* workspace
    const [a, b] = [addProject("a"), addProject("b")]
    yield* inProject(b, (registry) => registry.register)
    yield* inProject(a, (registry) => registry.rename("backend"))
    yield* inProject(a, (registry) => registry.register)
    writeFileSync(join(root, "registry", "damaged.json"), "{")
    const projects = yield* inProject(a, (registry) => registry.list)
    expect(projects.map(({ name }) => name)).toEqual(["b", "backend"])
    const taken = yield* Effect.exit(inProject(a, (registry) => registry.rename("b")))
    expect(Exit.isFailure(taken)).toBe(true)
  }).pipe(Effect.scoped),
)

it.effect("ProjectRegistry.resolve finds projects by directory and name", () =>
  Effect.gen(function* () {
    const { root, addProject, inProject } = yield* workspace
    const work = addProject("work")
    const write = (file: string, content: string) => {
      mkdirSync(dirname(join(work, file)), { recursive: true })
      writeFileSync(join(work, file), content)
    }
    write(".pix/config.json", "{}")
    write(".git/info/exclude", "drafts\n")
    write(".gitignore", "/notes\n")
    write("notes/deep/a.md", "")
    write("drafts/a.md", "")
    write("src/.gitignore", "generated\n")
    write("src/generated/a.md", "")
    write("src/lib/a.ts", "")
    const api = addProject("api")
    yield* inProject(api, ({ register }) => register)

    const resolve = (value: string) =>
      inProject(work, (registry) => registry.resolve(value)).pipe(
        Effect.provideService(StartDirectory, join(work, "src")),
      )
    const whole = (project: string) => [{ root: project, directory: "" }]
    expect(yield* resolve("lib")).toEqual([{ root: work, directory: "src/lib" }])
    expect(yield* resolve("generated")).toEqual(whole(join(work, "src", "generated")))
    expect(yield* resolve("../notes")).toEqual(whole(join(work, "notes")))
    expect(yield* resolve("../notes/deep")).toEqual(whole(join(work, "notes", "deep")))
    expect(yield* resolve(join(work, "drafts"))).toEqual(whole(join(work, "drafts")))
    expect(yield* resolve("api")).toEqual(whole(join(root, "api")))
    expect((yield* Effect.flip(resolve("missing"))).message).toContain(
      '"missing" is neither a directory nor an indexed project. Indexed projects: api.',
    )
  }),
)

it.effect("finds all Git repositories in a directory, relative to a given base", () =>
  Effect.gen(function* () {
    const { root, addProject, inProject } = yield* workspace
    const work = addProject("work")
    writeFileSync(join(work, ".gitignore"), "repos/\n")
    mkdirSync(join(work, ".git"))
    for (const name of ["ui/.git", "api/.git", "notes"]) {
      mkdirSync(join(work, "repos", name), { recursive: true })
    }
    const resolve = (value: string) =>
      inProject(work, (registry) => registry.resolve(value, work)).pipe(
        Effect.provideService(StartDirectory, root),
      )
    expect(yield* resolve("repos/*")).toEqual(
      ["api", "ui"].map((name) => ({ root: join(work, "repos", name), directory: "" })),
    )
    expect(yield* resolve(".")).toEqual([{ root: work, directory: "" }])
    expect(yield* resolve("missing/*")).toEqual([])
  }).pipe(Effect.scoped),
)

it.effect("in a worktree, a name of its own repository means the project in this worktree", () =>
  Effect.gen(function* () {
    const { root, addProject, inProject } = yield* workspace
    const [main, api, other] = [addProject("main"), addProject("main/api"), addProject("other")]
    const metadata = join(main, ".git", "worktrees", "w")
    mkdirSync(metadata, { recursive: true })
    writeFileSync(join(metadata, "commondir"), "../..\n")
    mkdirSync(join(root, "w", "api"), { recursive: true })
    writeFileSync(join(root, "w", ".git"), `gitdir: ${metadata}\n`)
    for (const directory of [main, api, other]) {
      yield* inProject(directory, ({ register }) => register)
    }

    const find = (directory: string, name: string) =>
      Effect.map(
        inProject(directory, (registry) => registry.find(name)),
        (projects) => projects.map((project) => project.root),
      )
    const worktree = join(root, "w")
    expect(yield* find(worktree, "main")).toEqual([worktree])
    expect(yield* find(worktree, "api")).toEqual([join(worktree, "api")])
    expect(yield* find(join(worktree, "api"), "main")).toEqual([worktree])
    expect(yield* find(worktree, "other")).toEqual([other])
    expect(yield* find(other, "main")).toEqual([main])
    rmSync(join(worktree, "api"), { recursive: true })
    expect(yield* find(worktree, "api")).toEqual([api])
  }).pipe(Effect.scoped),
)
