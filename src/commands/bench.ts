import { Effect } from "effect"
import { Command, Flag } from "effect/cli"

import { BenchProject } from "../application/bench-project.js"
import { BENCH_PROFILES, type BenchProfile } from "../domain/bench.js"
import { DEVICE_PRIORITY } from "../domain/device.js"
import { NonNegativeIntSchema, PositiveIntSchema } from "../domain/numeric.js"
import { ConfigStore, Display } from "../domain/ports.js"
import { reportError } from "../lib/errors/error-format.js"

const DEFAULT_WARMUP = 5
const DEFAULT_MEASURE_BATCHES = 10
const DEFAULT_BATCH_SIZES = [1, 4, 8, 16, 32, 64, 96, 128] as const
const DEFAULT_LLAMA_BATCH_SIZES = [1, 4, 8, 16] as const
const DEFAULT_SPARSE_BATCH_SIZES = [1, 2, 4, 8] as const
const DEFAULT_TIMEOUT = 60
const DEFAULT_PROFILE: BenchProfile = "balanced"

const benchCommandConfig = {
  warmup: Flag.Int("warmup").pipe(
    Flag.withSchema(NonNegativeIntSchema),
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Warmup batches per benchmark candidate (default: 5)"),
    Flag.withDefault(DEFAULT_WARMUP),
  ),
  measureBatches: Flag.Int("measure-batches").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Measured batches per benchmark candidate (default: 10)"),
    Flag.withDefault(DEFAULT_MEASURE_BATCHES),
  ),
  batchSize: Flag.Int("batch-size").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withMetavar("COUNT"),
    Flag.withDescription(
      "Dense batch candidate; may be repeated (llama.cpp default: 1,4,8,16; ONNX default: 1,4,8,16,32,64,96,128)",
    ),
    Flag.atLeast(0),
  ),
  sparseBatchSize: Flag.Int("sparse-batch-size").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withMetavar("COUNT"),
    Flag.withDescription("Sparse batch candidate; may be repeated (default: 1,2,4,8)"),
    Flag.atLeast(0),
  ),
  device: Flag.Literals("device", DEVICE_PRIORITY).pipe(
    Flag.withMetavar("DEVICE"),
    Flag.withDescription(
      "ONNX device to benchmark; llama.cpp uses its active device (default: all available ONNX devices)",
    ),
    Flag.atLeast(0),
  ),
  timeout: Flag.Int("timeout").pipe(
    Flag.withSchema(PositiveIntSchema),
    Flag.withMetavar("SECONDS"),
    Flag.withDescription("Timeout per benchmark measurement in seconds (default: 60)"),
    Flag.withDefault(DEFAULT_TIMEOUT),
  ),
  profile: Flag.Literals("profile", BENCH_PROFILES).pipe(
    Flag.withAlias("p"),
    Flag.withMetavar("PROFILE"),
    Flag.withDescription("Optimization objective (default: balanced)"),
    Flag.withDefault(DEFAULT_PROFILE),
  ),
  apply: Flag.Boolean("apply").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Write the recommendation for --profile to .pix/config.json"),
  ),
}

const benchCommand = Command.make(
  "bench",
  benchCommandConfig,
  ({ warmup, measureBatches, batchSize, sparseBatchSize, device, timeout, profile, apply }) =>
    Effect.gen(function* () {
      const d = yield* Display
      const store = yield* ConfigStore
      const config = yield* store.readConfig.pipe(
        Effect.catchTag("ConfigNotFoundError", () => Effect.succeed(undefined)),
      )
      const defaultCandidates = config?.embedder.llamaServer
        ? DEFAULT_LLAMA_BATCH_SIZES
        : DEFAULT_BATCH_SIZES
      const denseCandidates = batchSize.length > 0 ? batchSize : defaultCandidates
      const sparseCandidates =
        sparseBatchSize.length > 0 ? sparseBatchSize : DEFAULT_SPARSE_BATCH_SIZES
      const selectedDevices = device.length > 0 ? device : undefined

      const benchService = yield* BenchProject

      const result = yield* benchService.bench({
        warmup,
        measureBatches,
        batchSizes: denseCandidates,
        sparseBatchSizes: sparseCandidates,
        devices: selectedDevices,
        timeout,
        profile,
      })

      yield* d.json({
        profile: result.profile,
        warmup: result.warmup,
        measureBatches: result.measureBatches,
        batchSizes: denseCandidates,
        sparseBatchSizes: sparseCandidates,
        devices: selectedDevices ?? DEVICE_PRIORITY,
        timeout,
        measurements: result.measurements,
        sparseMeasurements: result.sparseMeasurements,
        recommendation: result.recommendation,
        sparseRecommendation: result.sparseRecommendation,
      })

      if (apply) {
        yield* benchService
          .applyConfig(result.recommendation, result.sparseRecommendation)
          .pipe(Effect.catch((e) => d.log(`Apply failed: ${(e as Error).message}`, "warn")))
      }
    }).pipe(Effect.catch(reportError)),
).pipe(
  Command.withDescription(
    "Measure Dense and Sparse embedding performance and recommend device-specific batch sizes",
  ),
  Command.withShortDescription("Benchmark embedding devices and batch sizes"),
  Command.withExamples([
    {
      command: "pix bench --device dml --device cpu --profile throughput",
      description: "Compare selected devices for throughput",
    },
    {
      command: "pix bench --profile balanced --apply",
      description: "Benchmark and write the balanced recommendation",
    },
  ]),
)

export { benchCommand }
