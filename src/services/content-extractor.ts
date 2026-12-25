import { Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"

import { UnsupportedFormat } from "../domain/errors.js"
import type { AllProcessorErrors } from "../domain/errors.js"
import { ContentExtractor, PdfParser } from "../domain/ports.js"
import type { ExtractedText } from "../domain/ports.js"
import { getExtension, getFilename } from "../lib/config/extension.js"
import { identityProcessor } from "../lib/config/processors.js"
import { buildExtensionRegistry } from "../lib/registry.js"
import { PdfParserLive } from "./pdf-parser.js"

const SCRIPT = { processor: identityProcessor }

const make = Effect.gen(function* () {
  const services = yield* Effect.context<FileSystem | PdfParser>()
  const registry = buildExtensionRegistry([])

  const extract = (
    file: string,
    known?: ExtractedText,
  ): Effect.Effect<ExtractedText, AllProcessorErrors> => {
    const ext = getExtension(file)

    // The scanner only passes on files without an extension when they are scripts.
    const entry = registry[ext] ?? (getFilename(file).includes(".") ? undefined : SCRIPT)
    if (!entry) {
      return Effect.fail(
        new UnsupportedFormat({
          message: `No processor for extension: ${ext}`,
          extension: ext,
        }),
      )
    }
    return entry.processor(file, known).pipe(Effect.provideContext(services))
  }

  return { extract } as const
})

export const ContentExtractorLive = Layer.effect(ContentExtractor, make).pipe(
  Layer.provide(PdfParserLive),
)
