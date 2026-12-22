/** Speed of one embedding channel with one batch size. */
export interface BenchMeasurement {
  readonly batchSize: number
  readonly chunksPerSecond: number
  readonly batchMs: number
  /** Why the measurement failed. */
  readonly error: string | null
}

/** Input options for the benchmark command, typically from CLI flags. */
export interface BenchOptions {
  /** Batches before the measurement starts. */
  readonly warmup: number
  readonly measureBatches: number
  readonly batchSizes: readonly number[]
  readonly sparseBatchSizes: readonly number[]
  /** Limit for one measurement in seconds. */
  readonly timeout: number
}

/** Measurements of one embedding channel. */
export interface BenchChannel {
  readonly measurements: readonly BenchMeasurement[]
  /** Fastest batch size, or `null` when no measurement succeeded. */
  readonly batchSize: number | null
}

/** Output of a benchmark run. */
export interface BenchResult {
  readonly dense: BenchChannel
  readonly sparse: BenchChannel
}
