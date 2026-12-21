import { execFile } from "node:child_process"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { promisify } from "node:util"

import { NodePath } from "@effect/platform-node"
import { Effect, Layer, Path, Predicate, Result } from "effect"

import {
  DEVICE_PRIORITY,
  type ChannelDevice,
  type DeviceFallback,
  type DeviceType,
} from "../domain/device.js"
import type { EmbeddingDtype } from "../domain/dtype.js"
import { ModelLoadError } from "../domain/errors.js"
import { DeviceDetection } from "../domain/ports.js"
import { resolveTransformersCacheDir } from "../lib/model-cache.js"

type FeatureExtractionPipelineLoader = (
  task: "feature-extraction",
  model: string,
  options: { readonly device: DeviceType; readonly dtype: EmbeddingDtype },
) => Promise<unknown>

/** Model loaded on `device`, plus the preferred devices that failed before it. */
export interface LoadedOnDevice<A> extends ChannelDevice {
  readonly device: DeviceType
  readonly value: A
}

const rootMessage = (cause: unknown): string => {
  let current = cause
  while (Predicate.hasProperty(current, "cause") && current.cause !== undefined)
    current = current.cause
  return Predicate.isError(current) ? current.message : String(current)
}

/** Transformers.js rejects devices that this platform's onnxruntime build does not contain. */
const isUnavailableOnPlatform = (reason: string) =>
  /^Unsupported device|backend not found/.test(reason)

/**
 * Onnxruntime prints the missing library only to native stderr, so ask the dynamic linker which
 * dependencies of its CUDA provider cannot be resolved.
 */
const missingCudaLibraries = Effect.tryPromise(async () => {
  const transformers = createRequire(import.meta.url).resolve("@huggingface/transformers")
  const runtime = createRequire(transformers).resolve("onnxruntime-node")
  const provider = join(
    dirname(runtime),
    "../bin/napi-v6/linux",
    process.arch,
    "libonnxruntime_providers_cuda.so",
  )
  const { stdout } = await promisify(execFile)("ldd", [provider])
  return [...stdout.matchAll(/^\s*(\S+) => not found$/gm)].map(([, library]) => library!)
}).pipe(Effect.orElseSucceed((): readonly string[] => []))

const describeFailure = (device: DeviceType, error: ModelLoadError): Effect.Effect<string> =>
  Effect.gen(function* () {
    const missing =
      device === "cuda" && process.platform === "linux" ? yield* missingCudaLibraries : []
    return missing.length > 0 ? `${missing.join(", ")} not found` : rootMessage(error)
  })

/**
 * Load a model once on the first working device. `auto` tries every device in the shared priority
 * order, an explicit device falls back to the CPU. Devices that do not exist on this platform are
 * not reported as fallbacks in `auto` mode.
 */
export const loadFirstAvailableDevice = <A>(
  model: string,
  requested: DeviceType | "auto",
  load: (device: DeviceType) => Effect.Effect<A, ModelLoadError>,
): Effect.Effect<LoadedOnDevice<A>, ModelLoadError> =>
  Effect.gen(function* () {
    const candidates =
      requested === "auto" ? DEVICE_PRIORITY : new Set<DeviceType>([requested, "cpu"])
    const failures: { readonly device: DeviceType; readonly error: ModelLoadError }[] = []
    for (const device of candidates) {
      const result = yield* load(device).pipe(Effect.result)
      if (Result.isFailure(result)) {
        failures.push({ device, error: result.failure })
        continue
      }
      const fallbacks: DeviceFallback[] = []
      for (const { device: failed, error } of failures) {
        if (requested === "auto" && isUnavailableOnPlatform(rootMessage(error))) continue
        fallbacks.push({ device: failed, reason: yield* describeFailure(failed, error) })
      }
      return { device, value: result.success, fallbacks }
    }
    return yield* (
      failures.at(-1)?.error ??
      new ModelLoadError({ message: `No device available for model "${model}"`, model })
    )
  })

const tryDevice = (
  model: string,
  dtype: EmbeddingDtype,
  device: DeviceType,
  loadPipeline: () => Promise<FeatureExtractionPipelineLoader>,
): Effect.Effect<DeviceType, ModelLoadError> =>
  Effect.tryPromise(() =>
    loadPipeline().then((p) => p("feature-extraction", model, { device, dtype })),
  ).pipe(
    Effect.as(device),
    Effect.mapError(
      (cause) =>
        new ModelLoadError({
          message: `Failed to load model "${model}" on device "${device}"`,
          model,
          cause,
        }),
    ),
  )

const make = Effect.gen(function* () {
  const path = yield* Path.Path
  const transformers = yield* Effect.tryPromise(() => import("@huggingface/transformers"))
  transformers.env.cacheDir = yield* resolveTransformersCacheDir({ projectRoot: path.resolve() })
  const { pipeline } = transformers

  const detectAll = (
    model: string,
    dtype: EmbeddingDtype,
  ): Effect.Effect<readonly DeviceType[], never> =>
    Effect.gen(function* () {
      const working: DeviceType[] = []
      for (const device of DEVICE_PRIORITY) {
        const result = yield* tryDevice(model, dtype, device, () => Promise.resolve(pipeline)).pipe(
          Effect.result,
        )
        if (Result.isSuccess(result)) {
          working.push(device)
        }
      }
      return working
    })

  return { detectAll } as const
})

/** Live implementation of DeviceDetection that attempts real model loading. */
export const DeviceDetectionLive = Layer.provideMerge(
  Layer.effect(DeviceDetection, make),
  NodePath.layer,
)
