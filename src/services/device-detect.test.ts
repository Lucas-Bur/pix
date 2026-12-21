import { beforeEach, describe, expect, it } from "@effect/vitest"
import { FeatureExtractionPipeline, pipeline as mockPipeline } from "@huggingface/transformers"
import { Effect } from "effect"
import { vi } from "vitest"

import { ModelLoadError } from "../domain/errors.js"
import { DeviceDetection } from "../domain/ports.js"
import { DeviceDetectionLive, loadFirstAvailableDevice } from "./device-detect.js"

vi.mock("@huggingface/transformers", () => ({
  pipeline: vi.fn(),
  FeatureExtractionPipeline: class FeatureExtractionPipeline {},
  env: { cacheDir: ".pix/cache" },
}))

const mockedPipeline = vi.mocked(mockPipeline)
const mockPipelineResult = FeatureExtractionPipeline.prototype

beforeEach(() => {
  mockedPipeline.mockReset()
})

describe("DeviceDetection", () => {
  it.effect("loadFirstAvailableDevice returns the value loaded on the first working device", () =>
    Effect.gen(function* () {
      const attempted: string[] = []
      const loaded = yield* loadFirstAvailableDevice("sparse-model", "auto", (device) =>
        Effect.gen(function* () {
          attempted.push(device)
          if (device === "coreml") return { runtime: "sparse" }
          return yield* new ModelLoadError({
            message: `${device} unavailable`,
            model: "sparse-model",
          })
        }),
      )

      expect(loaded).toMatchObject({ device: "coreml", value: { runtime: "sparse" } })
      expect(attempted).toEqual(["cuda", "dml", "coreml"])
    }),
  )

  it.effect("loadFirstAvailableDevice reports the final error after exhausting devices", () =>
    Effect.gen(function* () {
      const attempted: string[] = []
      const error = yield* Effect.flip(
        loadFirstAvailableDevice("sparse-model", "auto", (device) =>
          Effect.gen(function* () {
            attempted.push(device)
            return yield* new ModelLoadError({
              message: `${device} unavailable`,
              model: "sparse-model",
            })
          }),
        ),
      )

      expect(error).toBeInstanceOf(ModelLoadError)
      expect(error.message).toBe("cpu unavailable")
      expect(attempted).toEqual(["cuda", "dml", "coreml", "webgpu", "wasm", "cpu"])
    }),
  )

  it.effect("auto reports failed devices but not devices missing on this platform", () =>
    Effect.gen(function* () {
      const loaded = yield* loadFirstAvailableDevice("sparse-model", "auto", (device) => {
        if (device === "cpu") return Effect.succeed("loaded")
        const message =
          device === "webgpu"
            ? "no adapter found"
            : `Unsupported device: "${device}". Should be one of: webgpu, cpu.`
        return Effect.fail(
          new ModelLoadError({
            message: "Failed to load model",
            model: "sparse-model",
            cause: { cause: new Error(message) },
          }),
        )
      })

      expect(loaded.device).toBe("cpu")
      expect(loaded.fallbacks).toContainEqual({ device: "webgpu", reason: "no adapter found" })
      expect(loaded.fallbacks.some(({ device }) => device === "dml")).toBe(false)
    }),
  )

  it.effect("an explicit device falls back to the CPU and keeps the reason", () =>
    Effect.gen(function* () {
      const attempted: string[] = []
      const loaded = yield* loadFirstAvailableDevice("dense-model", "webgpu", (device) => {
        attempted.push(device)
        return device === "cpu"
          ? Effect.succeed("loaded")
          : Effect.fail(new ModelLoadError({ message: "no adapter found", model: "dense-model" }))
      })

      expect(attempted).toEqual(["webgpu", "cpu"])
      expect(loaded.device).toBe("cpu")
      expect(loaded.fallbacks).toEqual([{ device: "webgpu", reason: "no adapter found" }])
    }),
  )

  it.effect("detectAll returns all devices when all succeed", () =>
    Effect.gen(function* () {
      mockedPipeline.mockResolvedValue(mockPipelineResult)

      const detection = yield* DeviceDetection
      const devices = yield* detection.detectAll("test-model", "fp32")

      expect(devices).toEqual(["cuda", "dml", "coreml", "webgpu", "wasm", "cpu"])
      expect(mockedPipeline).toHaveBeenCalledTimes(6)
    }).pipe(Effect.provide(DeviceDetectionLive), Effect.scoped),
  )

  it.effect("detectAll returns only working devices when some fail", () =>
    Effect.gen(function* () {
      mockedPipeline.mockRejectedValueOnce(new Error("cuda unavailable"))
      mockedPipeline.mockRejectedValueOnce(new Error("dml unavailable"))
      mockedPipeline.mockResolvedValue(mockPipelineResult)

      const detection = yield* DeviceDetection
      const devices = yield* detection.detectAll("test-model", "fp32")

      expect(devices).toEqual(["coreml", "webgpu", "wasm", "cpu"])
    }).pipe(Effect.provide(DeviceDetectionLive), Effect.scoped),
  )

  it.effect("detectAll returns empty array when all devices fail", () =>
    Effect.gen(function* () {
      mockedPipeline.mockRejectedValue(new Error("all fail"))

      const detection = yield* DeviceDetection
      const devices = yield* detection.detectAll("test-model", "fp32")

      expect(devices).toEqual([])
      expect(mockedPipeline).toHaveBeenCalledTimes(6)
    }).pipe(Effect.provide(DeviceDetectionLive), Effect.scoped),
  )

  it.effect("detectAll preserves priority order in results", () =>
    Effect.gen(function* () {
      mockedPipeline.mockResolvedValue(mockPipelineResult)

      const detection = yield* DeviceDetection
      const devices = yield* detection.detectAll("test-model", "fp32")

      const calls = mockedPipeline.mock.calls
      expect(calls[0]![2]!.device).toBe("cuda")
      expect(calls[1]![2]!.device).toBe("dml")
      expect(calls[2]![2]!.device).toBe("coreml")
      expect(calls[3]![2]!.device).toBe("webgpu")
      expect(calls[4]![2]!.device).toBe("wasm")
      expect(calls[5]![2]!.device).toBe("cpu")
      expect(devices).toEqual(["cuda", "dml", "coreml", "webgpu", "wasm", "cpu"])
    }).pipe(Effect.provide(DeviceDetectionLive), Effect.scoped),
  )
})
