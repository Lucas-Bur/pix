/** Fence of a code block, also behind a list marker. Backticks after it make it inline code. */
const FENCE = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)?(`{3,}(?!.*`)|~{3,})/u
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/u

/**
 * Offsets at which a Markdown section starts: the start of the text and every `#` heading outside
 * of fenced code blocks.
 */
export const markdownSectionStarts = (text: string): readonly number[] => {
  const starts = [0]
  let fence: string | undefined
  let offset = 0
  for (const line of text.split("\n")) {
    const marker = FENCE.exec(line)?.[1]
    if (fence === undefined) {
      if (marker !== undefined) fence = marker
      else if (offset > 0 && HEADING.test(line)) starts.push(offset)
    } else if (marker !== undefined && marker.startsWith(fence) && line.trim() === marker) {
      fence = undefined
    }
    offset += line.length + 1
  }
  return starts
}
