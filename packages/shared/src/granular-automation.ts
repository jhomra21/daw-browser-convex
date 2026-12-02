import { createDefaultGranularParams } from './granular-params'

export const GRANULAR_AUTOMATION_PARAMETER_IDS = [
  'grainSize',
  'density',
  'position',
  'spray',
  'pitch',
  'reverseProbability',
  'stereoSpread',
  'volume',
  'attack',
  'decay',
  'sustain',
  'release',
  'keyFollow',
  'velocityToVolume',
  'jitter',
  'scanSpeed',
  'scanDistance',
  'shape',
] as const

export type GranularAutomationParameterId = typeof GRANULAR_AUTOMATION_PARAMETER_IDS[number]

const defaults = createDefaultGranularParams()

export const GRANULAR_AUTOMATION_DESCRIPTORS = {
  grainSize: { defaultValue: defaults.grainSizeMs, min: 5, max: 1000, unit: 'milliseconds' },
  density: { defaultValue: defaults.densityHz, min: 0.25, max: 200, unit: 'hz' },
  position: { defaultValue: defaults.position, min: 0, max: 1, unit: 'ratio' },
  spray: { defaultValue: defaults.spray, min: 0, max: 2, unit: 'seconds' },
  pitch: { defaultValue: defaults.pitchSemitones, min: -48, max: 48, unit: 'semitones' },
  reverseProbability: { defaultValue: defaults.reverseProbability, min: 0, max: 1, unit: 'ratio' },
  stereoSpread: { defaultValue: defaults.stereoSpread, min: 0, max: 1, unit: 'ratio' },
  volume: { defaultValue: defaults.volumeDb, min: -60, max: 12, unit: 'db' },
  attack: { defaultValue: defaults.ampEnvelope.attackSec, min: 0, max: 60, unit: 'seconds' },
  decay: { defaultValue: defaults.ampEnvelope.decaySec, min: 0, max: 60, unit: 'seconds' },
  sustain: { defaultValue: defaults.ampEnvelope.sustain, min: 0, max: 1, unit: 'ratio' },
  release: { defaultValue: defaults.ampEnvelope.releaseSec, min: 0, max: 60, unit: 'seconds' },
  keyFollow: { defaultValue: defaults.keyFollow, min: 0, max: 1, unit: 'ratio' },
  velocityToVolume: { defaultValue: defaults.velocityToVolume, min: 0, max: 1, unit: 'ratio' },
  jitter: { defaultValue: defaults.jitter, min: 0, max: 1, unit: 'ratio' },
  scanSpeed: { defaultValue: defaults.scanSpeed, min: 0, max: 4, unit: 'seconds-per-second' },
  scanDistance: { defaultValue: defaults.scanDistance, min: 0, max: 1, unit: 'ratio' },
  'shape': { defaultValue: defaults['shape'], min: 0, max: 1, unit: 'ratio' },
} satisfies Readonly<Record<GranularAutomationParameterId, {
  defaultValue: number
  min: number
  max: number
  unit: 'milliseconds' | 'seconds' | 'seconds-per-second' | 'hz' | 'ratio' | 'semitones' | 'db'
}>>

const isGranularAutomationParameterId = (value: string): value is GranularAutomationParameterId => (
  Object.hasOwn(GRANULAR_AUTOMATION_DESCRIPTORS, value)
)

export const granularAutomationKey = (
  trackId: string,
  instanceId: string,
  parameterId: GranularAutomationParameterId,
) => `instrument:${encodeURIComponent(trackId)}:${instanceId}:${parameterId}`

export const parseGranularAutomationKey = (value: string): {
  kind: 'instrument'
  trackId: string
  instanceId: string
  parameterId: GranularAutomationParameterId
} | undefined => {
  const parts = value.split(':')

  if (parts.length < 4 || parts[0] !== 'instrument' || !parts[1]) return undefined
  const parameterId = parts.at(-1)
  const instanceId = parts.slice(2, -1).join(':')

  if (!parameterId || !instanceId || !isGranularAutomationParameterId(parameterId)) return undefined

  return { kind: 'instrument', trackId: decodeURIComponent(parts[1]), instanceId, parameterId }
}
