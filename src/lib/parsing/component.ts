/** Part of a component file. */
interface Section {
  readonly start: number
  readonly end: number
  /** Whether the part is a `<script>` element whose code was kept. */
  readonly isScript: boolean
}

/** Component file prepared for the TypeScript parser. */
export interface Component {
  /**
   * The file with spaces instead of everything outside its scripts. All offsets and lines are those
   * of the file.
   */
  readonly script: string
  /** Parts that cover the whole file: scripts, and what is between them from each tag on. */
  readonly sections: readonly Section[]
}

/** Comments hide the elements in them. Templates and styles only count at the start of a line. */
const MARKUP = /<!--|<script(?=[\s/>])|^<(?:template|style)(?=[\s/>])/gimu

/** Rest of an opening tag. Attributes can contain `>`. */
const TAG_REST = /((?:"[^"]*"|'[^']*'|[^>"'])*)>/uy

const SCRIPT_END = /<\/script\s*>/giu

/** Attributes of scripts in another language, for example `type="application/json"`. */
const OTHER_LANGUAGE =
  /(?:^|\s)(?:lang\s*=\s*["']?(?![jt]sx?\b|typescript\b|javascript\b)|type\s*=\s*["']?(?!module\b|(?:text|application)\/(?:java|type)script\b))\w/iu

const blank = (text: string): string => text.replace(/[^\r\n]/gu, (char) => " ".repeat(char.length))

/** First match at or after `start`. */
const matchFrom = (pattern: RegExp, text: string, start: number): RegExpExecArray | null => {
  pattern.lastIndex = start
  return pattern.exec(text)
}

/**
 * Find the scripts of a Vue or Svelte component. Text without the end of its tag, script, or
 * comment counts as text, and is searched only once, so the time stays proportional to the file.
 */
export const readComponent = (text: string): Component => {
  const sections: Section[] = []
  let script = ""
  let start = 0
  let hasCommentEnd = true
  const closeSection = (end: number) => {
    if (end > start) sections.push({ start, end, isScript: false })
    start = end
  }
  let position = 0
  for (let found; (found = matchFrom(MARKUP, text, position)) !== null;) {
    const { 0: markup, index } = found
    position = index + markup.length
    if (markup === "<!--") {
      const end: number = hasCommentEnd ? text.indexOf("-->", position) : -1
      hasCommentEnd = end !== -1
      if (hasCommentEnd) position = end
      continue
    }
    if (!/^<script$/iu.test(markup)) {
      closeSection(index)
      continue
    }
    const tag = matchFrom(TAG_REST, text, position)
    if (tag === null) break
    const attributes = tag[1]!
    position += tag[0].length
    if (attributes.endsWith("/")) continue
    const codeStart = position
    const close = matchFrom(SCRIPT_END, text, codeStart)
    if (close === null) break
    position = close.index + close[0].length
    if (OTHER_LANGUAGE.test(attributes)) continue
    closeSection(index)
    script += blank(text.slice(script.length, codeStart)) + text.slice(codeStart, close.index)
    start = position
    sections.push({ start: index, end: start, isScript: true })
  }
  closeSection(text.length)
  return { script: script + blank(text.slice(script.length)), sections }
}
