// How a device meter moves between the core's readings: a fast attack, a slower release and a peak-hold tick. Levels are linear
// peaks (0 to 1 and above); the meter shows them on a 60 dB range, the way the track meters read.
export type MeterLevel = { level: number; hold: number; holdUntilMs: number }

export const silentMeter: MeterLevel = { level: 0, hold: 0, holdUntilMs: 0 }

const floorDb = -60
const attackMs = 15
const releaseMs = 350
const holdMs = 1200
const holdFallMs = 600
const settleEpsilon = 0.002

// Linear amplitude to a 0..1 position on the meter.
export const meterPosition = (linear: number) => linear <= 0 ? 0 : Math.min(1, Math.max(0, 1 + 20 * Math.log10(linear) / -floorDb))

const approach = (from: number, to: number, dtMs: number, timeConstantMs: number) => {
  const next = from + (to - from) * (1 - Math.exp(-dtMs / timeConstantMs))

  return Math.abs(to - next) < settleEpsilon ? to : next
}

export const stepMeter = (state: MeterLevel, linear: number, dtMs: number, nowMs: number): MeterLevel => {
  const target = meterPosition(linear)
  const level = approach(state.level, target, dtMs, target > state.level ? attackMs : releaseMs)

  if (level >= state.hold) return { level, hold: level, holdUntilMs: nowMs + holdMs }

  return { level, hold: nowMs > state.holdUntilMs ? approach(state.hold, level, dtMs, holdFallMs) : state.hold, holdUntilMs: state.holdUntilMs }
}

export const meterSettled = (state: MeterLevel, linear: number) => state.level === meterPosition(linear) && state.hold === state.level

// Gain reduction in decibels follows the core's value at once on the way up and lets go over the release time.
const reductionReleaseMs = 250

export const stepReduction = (current: number, targetDb: number, dtMs: number) => targetDb >= current ? targetDb : approach(current, targetDb, dtMs, reductionReleaseMs)
