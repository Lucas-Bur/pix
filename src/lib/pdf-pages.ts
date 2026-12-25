/** Line that separates two pages in the text of a PDF. It cannot occur inside of a page. */
export const PAGE_BREAK = "\f"

/** Join pages to one text that keeps their borders. */
export const joinPages = (pages: readonly string[]): string =>
  pages.map((page) => page.replaceAll(PAGE_BREAK, " ")).join(`\n${PAGE_BREAK}\n`)
