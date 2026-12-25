import { expect, it } from "@effect/vitest"

import type { FileModule } from "../../domain/import-names.js"
import { buildImportNameIndex, rankImportNames } from "./import-names.js"

/** Files that the query finds when `file` imports the name `wantedThing` from a module. */
const found = (
  file: string,
  from: string,
  others: readonly string[],
  packages: Readonly<Record<string, string>> = {},
  names: readonly string[] = ["wantedThing"],
) => {
  const modules: { file: string; module: FileModule }[] = [
    { file, module: { imports: [{ from, names }] } },
    ...others.map((other) => ({ file: other, module: { imports: [] } })),
    ...Object.entries(packages).map(([directory, packageName]) => ({
      file: `${directory}/package.json`,
      module: { packageName, imports: [] },
    })),
  ]
  return rankImportNames("wanted thing", buildImportNameIndex(modules)).map((ranked) => ranked.file)
}

it.each([
  ["src/a/b.ts", "../c.js", "src/c.ts"],
  ["src/a/b.ts", "./c", "src/a/c/index.ts"],
  ["b.mjs", "./c.mjs", "c.mjs"],
  ["src/App.vue", "@/c", "src/c.ts"],
  ["src/a/b.ts", "../C.vue", "src/C.vue"],
  ["src/App.svelte", "./C.svelte", "src/C.svelte"],
  ["src/App.svelte", "./state.svelte.js", "src/state.svelte.ts"],
  ["src/App.svelte", "./state.svelte", "src/state.svelte.ts"],
  ["src/a/b.ts", "..", "src/index.ts"],
  ["a/b.ts", "../", "index.ts"],
  ["src/a/b.ts", "~/c", "src/c.tsx"],
  ["apps/web/src/a/b.ts", "@/c", "apps/web/src/c.ts"],
  ["apps/web/src/b.ts", "@scope/tools", "packages/tools/src/index.ts"],
  ["apps/web/src/b.ts", "@scope/tools/text/split", "packages/tools/src/text/split.ts"],
  ["apps/web/src/b.ts", "plain/lib/split.js", "packages/plain/lib/split.js"],
])("%s finds TypeScript module %s", (file, from, target) => {
  const packages = { "packages/tools": "@scope/tools", "packages/plain": "plain" }
  expect(found(file, from, [target, "src/unrelated.ts"], packages)).toEqual([target])
})

it.each([
  ["app/ui/main.py", ".", "app/ui/__init__.py"],
  ["app/ui/main.py", ".forms", "app/ui/forms.py"],
  ["app/ui/main.py", "..library.models", "app/library/models.py"],
  ["app/ui/main.py", "app.library", "app/library/__init__.py"],
  ["tests/main.py", "app.library", "src/app/library.py"],
])("%s finds Python module %s", (file, from, target) => {
  expect(found(file, from, [target, "unrelated.py"])).toEqual([target])
})

it("a directory specifier does not name a file next to the directory", () => {
  expect(found("a/b.ts", ".", ["a.ts", "a/index.ts"])).toEqual(["a/index.ts"])
  expect(found("a/b.py", ".", ["a.py", "a/__init__.py"])).toEqual(["a/__init__.py"])
})

it("a Python alias counts for the module and names no other file", () => {
  const index = buildImportNameIndex([
    {
      file: "app/main.py",
      module: { imports: [{ from: ".", names: ["config"], aliases: ["settings"] }] },
    },
    ...["app/__init__.py", "app/config.py", "app/settings.py"].map((file) => ({
      file,
      module: { imports: [] },
    })),
  ])
  expect(index.files).toEqual(["app/__init__.py", "app/config.py"])
  expect(rankImportNames("settings", index).map(({ file }) => file)).toEqual(["app/__init__.py"])
})

it("a Python name can be a file of the package", () => {
  const files = ["app/wanted.py", "app/thing.py"]
  expect(found("app/main.py", ".", files, {}, ["wanted", "other"])).toEqual(["app/wanted.py"])
})

it.each([
  ["src/main.rs", "crate::display::Display::new", "src/display/mod.rs"],
  ["src/display/mod.rs", "crate::display::color::Rgb", "src/display/color.rs"],
  ["term/src/grid/row.rs", "crate::index::Line", "term/src/index.rs"],
  ["src/grid/row.rs", "super::storage::Storage", "src/grid/storage.rs"],
  ["src/grid/row.rs", "super::super::index::Line", "src/index.rs"],
  ["src/grid.rs", "self::row::Row", "src/grid/row.rs"],
])("%s finds Rust module %s", (file, from, target) => {
  expect(found(file, from, [target, "src/unrelated.rs"])).toEqual([target])
})

it("imports of unknown modules and of the file itself count for nothing", () => {
  expect(found("src/a.ts", "effect", ["src/b.ts"])).toEqual([])
  expect(found("src/a.ts", "../../outside", ["src/b.ts"])).toEqual([])
  expect(found("src/a.ts", "./a", ["src/b.ts"])).toEqual([])
})

it("a file that is imported more often under a name ranks first", () => {
  const imports = (from: string, ...names: string[]) => ({ imports: [{ from, names }] })
  const index = buildImportNameIndex([
    { file: "a.ts", module: imports("./once", "loadConfig", "parse") },
    { file: "b.ts", module: imports("./often", "loadConfig", "print") },
    { file: "c.ts", module: imports("./often", "loadConfig", "print") },
    { file: "often.ts", module: { imports: [] } },
    { file: "once.ts", module: { imports: [] } },
  ])
  const files = rankImportNames("how is the config loaded? load config", index)
  expect(files.map(({ file }) => file)).toEqual(["often.ts", "once.ts"])
  expect(rankImportNames("constructor", index)).toEqual([])
})
