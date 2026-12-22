import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { NodeServices } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import { Effect, Exit, Layer } from "effect"

import { ProjectRegistry } from "../domain/ports.js"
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
