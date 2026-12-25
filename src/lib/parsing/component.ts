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

/** A script from the end of `<script` on, or `null` when its tag or the script never ends. */
const readScript = (text: string, position: number) => {
  const tag = matchFrom(TAG_REST, text, position)
  if (tag === null) return null
  const attributes = tag[1]!
  const codeStart = position + tag[0].length
  if (attributes.endsWith("/"))
    return { isCode: false, codeStart, codeEnd: codeStart, end: codeStart }
  const close = matchFrom(SCRIPT_END, text, codeStart)
  if (close === null) return null
  return {
    isCode: !OTHER_LANGUAGE.test(attributes),
    codeStart,
    codeEnd: close.index,
    end: close.index + close[0].length,
  }
}

/**
 * Find the scripts of a Vue or Svelte component. Text without the end of its tag, script, or
 * comment counts as text, and is searched only once, so the time stays proportional to the file.
 */
export const readComponent = (text: string): Component => {
  const sections: Section[] = []
  const lastCommentEnd = text.lastIndexOf("-->")
  let script = ""
  let start = 0
  const closeSection = (end: number) => {
    if (end > start) sections.push({ start, end, isScript: false })
    start = end
  }
  let position = 0
  for (let found; (found = matchFrom(MARKUP, text, position)) !== null;) {
    const { 0: markup, index } = found
    position = index + markup.length
    if (markup === "<!--") {
      if (position <= lastCommentEnd) position = text.indexOf("-->", position)
    } else if (markup.toLowerCase() === "<script") {
      const element = readScript(text, position)
      if (element === null) break
      position = element.end
      if (!element.isCode) continue
      closeSection(index)
      script += blank(text.slice(script.length, element.codeStart))
      script += text.slice(element.codeStart, element.codeEnd)
      start = position
      sections.push({ start: index, end: start, isScript: true })
    } else {
      closeSection(index)
    }
  }
  closeSection(text.length)
  return { script: script + blank(text.slice(script.length)), sections }
}
