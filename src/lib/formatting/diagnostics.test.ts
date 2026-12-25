import { expect, test } from "@effect/vitest"

import { formatMissingParsers } from "./diagnostics.js"

test("tells PDFs that are not searched from code split along lines", () => {
  const python = { parser: "python", files: 3 } as const
  const pdf = { parser: "pdf", files: 2 } as const
  expect(formatMissingParsers([])).toBeNull()
  expect(formatMissingParsers([pdf])).toBe(
    "PDF files not searched, because the parser for them is not installed: 2. Run pix parser add pdf",
  )
  expect(formatMissingParsers([python, pdf])).toBe(
    "Files split along lines, because their parser is not installed or does not load: 3 python. PDF files not searched, because the parser for them is not installed: 2. Run pix parser add python pdf",
  )
})
