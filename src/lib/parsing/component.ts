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

/**
 * Comments hide the elements in them. Scripts come before other tags, because they can contain
 * them.
 */
const ELEMENTS =
  /<!--[\s\S]*?(?:-->|$)|(<script\b((?:"[^"]*"|'[^']*'|[^>"'])*)>)([\s\S]*?)<\/script\s*>|^<(?:template|style)\b/gimu

/** Attributes of scripts in another language, for example `type="application/json"`. */
const OTHER_LANGUAGE =
  /\b(?:lang\s*=\s*["']?(?![jt]sx?\b|typescript\b|javascript\b)|type\s*=\s*["']?(?!module\b|(?:text|application)\/(?:java|type)script\b))\w/iu

const blank = (text: string): string => text.replace(/[^\r\n]/gu, (char) => " ".repeat(char.length))

/** Find the scripts of a Vue or Svelte component. */
export const readComponent = (text: string): Component => {
  const sections: Section[] = []
  let script = ""
  let start = 0
  const closeSection = (end: number) => {
    if (end > start) sections.push({ start, end, isScript: false })
    start = end
  }
  for (const { 0: element, 1: tag, 2: attributes = "", 3: code = "", index } of text.matchAll(
    ELEMENTS,
  )) {
    if (element.startsWith("<!--")) continue
    if (tag === undefined) {
      closeSection(index)
      continue
    }
    if (OTHER_LANGUAGE.test(attributes)) continue
    closeSection(index)
    const codeStart = index + tag.length
    script += blank(text.slice(script.length, codeStart)) + code
    start = index + element.length
    sections.push({ start: index, end: start, isScript: true })
  }
  closeSection(text.length)
  return { script: script + blank(text.slice(script.length)), sections }
}
