export const DEFAULT_MIXER_VOLUME = 1
const MAX_MIXER_VOLUME = 2
const MIXER_VOLUME_MIN_DB = -60
const MIXER_VOLUME_MAX_DB = 6
export const MIXER_VOLUME_SLIDER_STEP = 0.001

import { linearFromDb } from './decibels'

export const DEFAULT_MASTER_VOLUME = DEFAULT_MIXER_VOLUME

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

export function normalizeMixerVolume(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MIXER_VOLUME

  return Math.round(clamp(value, 0, MAX_MIXER_VOLUME) * 100) / 100
}

/** Pan as a percent of full pan: "C" at centre, "25L", "50R". */
export function formatMixerPan(value: number): string {
  const percent = Number.isFinite(value) ? Math.round(clamp(Math.abs(value), 0, 1) * 100) : 0

  return percent === 0 ? 'C' : `${percent}${value < 0 ? 'L' : 'R'}`
}

export function normalizeMixerPan(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError('Track pan must be finite.')

  return clamp(value, -1, 1)
}

export function normalizeMasterVolume(value: number): number {
  return normalizeMixerVolume(value)
}

export function mixerVolumeToDb(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return Number.NEGATIVE_INFINITY

  return 20 * Math.log10(value)
}

export function formatMixerVolumeDb(value: number): string {
  const normalized = Number.isFinite(value)
    ? clamp(value, 0, MAX_MIXER_VOLUME)
    : 0

  if (normalized === 0) return '-inf'
  const db = mixerVolumeToDb(normalized)
  const formatted = db.toFixed(1)

  return db > 0 ? `+${formatted}` : formatted
}

export function mixerVolumeFromDb(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MIXER_VOLUME

  if (value <= MIXER_VOLUME_MIN_DB) return 0

  return normalizeMixerVolume(linearFromDb(clamp(value, MIXER_VOLUME_MIN_DB, MIXER_VOLUME_MAX_DB)))
}

export function mixerVolumeToSliderPosition(value: number): number {
  const db = mixerVolumeToDb(value)

  if (!Number.isFinite(db)) return 0

  return clamp(
    (db - MIXER_VOLUME_MIN_DB) / (MIXER_VOLUME_MAX_DB - MIXER_VOLUME_MIN_DB),
    0,
    1,
  )
}

/** The gain at a fader position, not rounded to the volume's 0.01 step; 0 at the bottom. */
export function mixerSliderPositionToGain(position: number): number {
  const normalizedPosition = clamp(
    Number.isFinite(position) ? position : 0,
    0,
    1,
  )

  if (normalizedPosition === 0) return 0

  return linearFromDb(
    MIXER_VOLUME_MIN_DB +
      normalizedPosition * (MIXER_VOLUME_MAX_DB - MIXER_VOLUME_MIN_DB),
  )
}

export function mixerSliderPositionToVolume(position: number): number {
  return normalizeMixerVolume(mixerSliderPositionToGain(position))
}
