import { Data } from "effect"

import type { DisplaySeverity } from "../domain/ports.js"

export type DisplayEntry = Data.TaggedEnum<{
  readonly intro: { readonly title: string }
  readonly outro: { readonly message: string }
  readonly log: { readonly message: string; readonly severity: DisplaySeverity }
  readonly note: { readonly content: string; readonly title?: string }
  readonly text: { readonly message: string }
  readonly table: {
    readonly header: readonly string[]
    readonly rows: readonly (readonly string[])[]
  }
  readonly spinner: { readonly message: string }
  readonly progress: { readonly message: string; readonly max: number }
  readonly updateInteractive: {
    readonly message: string
    readonly advanceBy?: number
    readonly setTo?: number
    readonly setToPercent?: number
  }
  readonly select: {
    readonly message: string
    readonly options: readonly string[]
    readonly defaultValue?: string
  }
  readonly multiSelect: {
    readonly message: string
    readonly options: readonly string[]
    readonly selected: readonly string[]
  }
  readonly json: { readonly data: unknown }
}>

export const DisplayEntry = Data.taggedEnum<DisplayEntry>()
