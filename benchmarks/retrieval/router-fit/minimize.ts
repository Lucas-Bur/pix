/** Value at a point. The function writes the gradient into its second argument. */
export type Differentiable = (point: Float64Array, gradient: Float64Array) => number

const HISTORY = 10

const dot = (left: Float64Array, right: Float64Array): number =>
  left.reduce((sum, value, index) => sum + value * right[index]!, 0)

const addScaled = (point: Float64Array, direction: Float64Array, factor: number): Float64Array =>
  point.map((value, index) => value + factor * direction[index]!)

interface Correction {
  readonly step: Float64Array
  readonly change: Float64Array
  readonly curvature: number
}

/** Direction of L-BFGS: the gradient, corrected by the curvature of the last steps. */
const descend = (gradient: Float64Array, history: readonly Correction[]): Float64Array => {
  let direction: Float64Array = gradient.map((value) => -value)
  const factors = history.toReversed().map(({ step, change, curvature }) => {
    const factor = dot(step, direction) / curvature
    direction = addScaled(direction, change, -factor)
    return factor
  })
  const last = history.at(-1)
  if (last) {
    const scale = last.curvature / dot(last.change, last.change)
    direction = direction.map((value) => value * scale)
  }
  for (const [index, { step, change, curvature }] of history.entries()) {
    const factor = factors[history.length - 1 - index]!
    direction = addScaled(direction, step, factor - dot(change, direction) / curvature)
  }
  return direction
}

interface Position {
  readonly point: Float64Array
  readonly value: number
  readonly gradient: Float64Array
}

/** Walk along the direction, halving the step until the value falls enough. */
const step = (
  visit: (point: Float64Array) => Position,
  from: Position,
  direction: Float64Array,
  slope: number,
  firstLength: number,
): Position => {
  let length = firstLength
  let next = visit(addScaled(from.point, direction, length))
  // Negated, because a step that is far too long can end in NaN.
  while (!(next.value <= from.value + 1e-4 * length * slope) && length > 1e-10) {
    length /= 2
    next = visit(addScaled(from.point, direction, length))
  }
  return next
}

/** Minimize a smooth function with L-BFGS. */
export const minimize = (
  evaluate: Differentiable,
  start: Float64Array,
  iterations = 60,
): Float64Array => {
  const visit = (point: Float64Array): Position => {
    const gradient = new Float64Array(point.length)
    return { point, value: evaluate(point, gradient), gradient }
  }
  let current = visit(start)
  const history: Correction[] = []
  for (let iteration = 0; iteration < iterations; iteration++) {
    const direction = descend(current.gradient, history)
    const slope = dot(current.gradient, direction)
    // The first step has no curvature to scale it.
    const length = history.length > 0 ? 1 : Math.min(1, 1 / Math.sqrt(-slope))
    const next = step(visit, current, direction, slope, length)
    const fall = current.value - next.value
    if (!(fall > 0)) break
    const moved = addScaled(next.point, current.point, -1)
    const change = addScaled(next.gradient, current.gradient, -1)
    const curvature = dot(moved, change)
    if (curvature > 1e-14) history.push({ step: moved, change, curvature })
    if (history.length > HISTORY) history.shift()
    current = next
    if (fall < 1e-9) break
  }
  return current.point
}
