import { NodePath } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import type { FileTree } from "@lucas-bur/effect-memfs"
import { Effect, Layer, Option } from "effect"

import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { findLinkedWorktree, findProjectRoot } from "./worktree.js"

const root = process.cwd()
const find = (directory: string, contents: FileTree) =>
  findLinkedWorktree(`${root}/${directory}`).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.provide(Layer.merge(NodePath.layer, memoryFsLayer(contents))),
  )

it.effect("finds the main checkout for a project inside a linked worktree", () =>
  Effect.gen(function* () {
    const contents = {
      "main/.git/worktrees/w/commondir": "../..\n",
      "w/.git": `gitdir: ${root}/main/.git/worktrees/w\n`,
      "w/packages/app/a.ts": "",
    }
    const commonDirectory = `${root}/main/.git`
    expect(yield* find("w", contents)).toEqual({
      commonDirectory,
      projectPath: "",
      mainProject: `${root}/main`,
    })
    expect(yield* find("w/packages/app", contents)).toEqual({
      commonDirectory,
      projectPath: "packages/app",
      mainProject: `${root}/main/packages/app`,
    })
  }),
)

it.effect("has no main checkout in a bare repository", () =>
  Effect.gen(function* () {
    const found = yield* find("w", {
      "repo.git/worktrees/w/commondir": "../..",
      "w/.git": "gitdir: ../repo.git/worktrees/w",
    })
    expect(found).toEqual({
      commonDirectory: `${root}/repo.git`,
      projectPath: "",
      mainProject: undefined,
    })
  }),
)

it.effect("ignores main checkouts, submodules, and directories without Git", () =>
  Effect.gen(function* () {
    expect(yield* find("main", { "main/.git/HEAD": "ref" })).toBeUndefined()
    expect(
      yield* find("main/sub", {
        "main/.git/modules/sub/HEAD": "ref",
        "main/sub/.git": "gitdir: ../.git/modules/sub",
      }),
    ).toBeUndefined()
    expect(yield* find("plain", { "plain/a.ts": "" })).toBeUndefined()
  }),
)

const findRoot = (directory: string, contents: FileTree) =>
  findProjectRoot(`${root}/${directory}`).pipe(
    Effect.map((found) => found.slice(root.length + 1)),
    Effect.provide(Layer.merge(NodePath.layer, memoryFsLayer(contents))),
  )

it.effect("finds the closest project inside the checkout", () =>
  Effect.gen(function* () {
    const contents = {
      "code/.pix/config.json": "{}",
      "code/repo/.git/HEAD": "ref",
      "code/repo/src/lib/a.ts": "",
    }
    // The project above the checkout covers other repositories, not this one.
    expect(yield* findRoot("code/repo/src/lib", contents)).toBe("code/repo/src/lib")
    const indexed = { ...contents, "code/repo/.pix/index.db": "" }
    expect(yield* findRoot("code/repo/src/lib", indexed)).toBe("code/repo")
    const nested = { ...indexed, "code/repo/src/.pix/config.json": "{}" }
    expect(yield* findRoot("code/repo/src/lib", nested)).toBe("code/repo/src")
    // Without Git nothing limits the search, so only the directory itself counts.
    expect(yield* findRoot("plain/a", { "plain/.pix/index.db": "", "plain/a/b.ts": "" })).toBe(
      "plain/a",
    )
  }),
)

it.effect("uses the project layout of the main checkout in a new worktree", () =>
  Effect.gen(function* () {
    const contents = {
      "main/.git/worktrees/w/commondir": "../..",
      "w/.git": `gitdir: ${root}/main/.git/worktrees/w`,
      "w/packages/app/src/a.ts": "",
    }
    expect(yield* findRoot("w/packages/app/src", contents)).toBe("w/packages/app/src")
    const whole = { ...contents, "main/.pix/index.db": "" }
    expect(yield* findRoot("w/packages/app/src", whole)).toBe("w")
    const part = { ...contents, "main/packages/app/.pix/index.db": "" }
    expect(yield* findRoot("w/packages/app/src", part)).toBe("w/packages/app")
  }),
)
