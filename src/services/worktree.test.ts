import { NodePath } from "@effect/platform-node"
import { expect, it } from "@effect/vitest"
import type { FileTree } from "@lucas-bur/effect-memfs"
import { Effect, Layer, Option } from "effect"

import { memoryFsLayer } from "../../tests/test-utils/memfs.js"
import { findLinkedWorktree } from "./worktree.js"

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
