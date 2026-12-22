import { homedir } from "node:os"
import { join, parse } from "node:path"

import { expect, test } from "@effect/vitest"

import { isTooBroad } from "./project-directory.js"

test("only the home directory and the root of a drive are too broad for a project", () => {
  expect(isTooBroad(homedir())).toBe(true)
  expect(isTooBroad(parse(homedir()).root)).toBe(true)
  expect(isTooBroad(join(homedir(), "code"))).toBe(false)
})
