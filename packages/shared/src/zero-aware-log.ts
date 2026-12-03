// The scale of a logarithmic control whose range starts at zero: a linear stretch from zero to `zeroFloor` takes the first
// `ZERO_AWARE_LOG_FRACTION` of the travel, then the rest is logarithmic. Knobs and automation parameters share it.
export const ZERO_AWARE_LOG_FRACTION = 0.08

export const ZERO_AWARE_LOG_FLOOR = 0.001

export const usesZeroAwareLog = (min: number, max: number, zeroFloor = ZERO_AWARE_LOG_FLOOR) => min === 0 && max > zeroFloor

export const zeroAwareLogFraction = (value: number, max: number, zeroFloor = ZERO_AWARE_LOG_FLOOR): number => {
  if (value <= 0) return 0

  if (value <= zeroFloor) return value / zeroFloor * ZERO_AWARE_LOG_FRACTION

  return ZERO_AWARE_LOG_FRACTION + (
    (Math.log(value) - Math.log(zeroFloor)) / (Math.log(max) - Math.log(zeroFloor))
  ) * (1 - ZERO_AWARE_LOG_FRACTION)
}

export const zeroAwareLogValue = (fraction: number, max: number, zeroFloor = ZERO_AWARE_LOG_FLOOR): number => {
  if (fraction <= ZERO_AWARE_LOG_FRACTION) return fraction / ZERO_AWARE_LOG_FRACTION * zeroFloor

  return Math.exp(
    Math.log(zeroFloor)
    + (fraction - ZERO_AWARE_LOG_FRACTION) / (1 - ZERO_AWARE_LOG_FRACTION)
      * (Math.log(max) - Math.log(zeroFloor)),
  )
}
