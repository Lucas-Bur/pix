import { describe, expect, it } from "@effect/vitest"

import { markdownSectionStarts } from "./markdown.js"

const sections = (text: string) => {
  const starts = markdownSectionStarts(text)
  return starts.map((start, index) => text.slice(start, starts[index + 1]))
}

describe("markdownSectionStarts", () => {
  it("starts a section at every heading and keeps the text before the first one", () => {
    expect(sections("intro\n# One\ntext\n### Two\nmore")).toEqual([
      "intro\n",
      "# One\ntext\n",
      "### Two\nmore",
    ])
  })

  it("does not start a section at the first line twice", () => {
    expect(sections("# One\ntext")).toEqual(["# One\ntext"])
  })

  it("ignores comments in fenced code, also with nested fences", () => {
    const text = "# One\n````md\n```sh\n# comment\n```\n# still code\n````\n## Two\n"
    expect(sections(text)).toEqual([text.slice(0, text.indexOf("## Two")), "## Two\n"])
  })

  it("recognizes fences in lists and ignores inline code with three backticks", () => {
    const list =
      "# One\n1. ```sh\n   # comment\n   ```\n   - text\n\n     ```sh\n# code\n     ```\n"
    expect(sections(`${list}## Two\n`)).toEqual([list, "## Two\n"])
    expect(sections("```a``` b\n# One\n")).toEqual(["```a``` b\n", "# One\n"])
  })

  it("does not take #tags for headings and supports Windows line endings", () => {
    expect(sections("#tag\r\n# One\r\n```\r\n# code\r\n```\r\n# Two\r\n")).toEqual([
      "#tag\r\n",
      "# One\r\n```\r\n# code\r\n```\r\n",
      "# Two\r\n",
    ])
  })
})
