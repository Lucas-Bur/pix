import { expect, test } from "@effect/vitest"

import { immutableAddress } from "./immutable-address.js"

test("escapes characters that have a meaning in an address", () => {
  expect(immutableAddress("/a b/50%?#.db", false)).toBe("file:///a%20b/50%25%3F%23.db?immutable=1")
})

test("keeps the server of a Windows network path out of the host, which SQLite rejects", () => {
  expect(immutableAddress("C:\\a b\\index.db", true)).toBe("file:///C:/a%20b/index.db?immutable=1")
  expect(immutableAddress("\\\\wsl.localhost\\Ubuntu\\index.db", true)).toBe(
    "file:////wsl.localhost/Ubuntu/index.db?immutable=1",
  )
})
