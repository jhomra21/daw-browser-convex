import {
  normalizeAudioSourceMetadataPatch,
  type AudioSourceKind,
} from './audio-source-rules'
import { normalizeSamplerInterpolation, type SamplerEnvelopeMode, type SamplerInterpolation } from './sampler-params'
import { isJsonBoolean, isJsonNumber, isJsonObject, isJsonString, type JsonValue } from './json-value'

export type DrumRackPadSample = {
  assetKey: string
  url: string
  name?: string
  sourceKind: AudioSourceKind
  source: {
    durationSec: number
    sampleRate: number
    channelCount: number
  }
}

export type DrumRackPadParams = {
  id: string
  note: number
  name?: string
  sample?: DrumRackPadSample
  gain: number
  pan: number
  transpose: number
  startSec: number
  endSec?: number
  mute: boolean
  chokeGroup: number
  // Trigger plays the pad's sample out after the note ends; Gate releases at note-off.
  envelopeMode: SamplerEnvelopeMode
}

export type DrumRackParams = {
  pads: DrumRackPadParams[]
  // The rack reads every pad with this interpolation.
  interpolation: SamplerInterpolation
  selectedPadId?: string
}

export type DrumRackPadSampleInput = JsonValue

export type DrumRackPadParamsInput = JsonValue

export type DrumRackParamsInput = JsonValue

export type DrumRackSampleAssignment = DrumRackPadSample

// Pad i plays note i (Live's layout); the pads shown at first, C1 (36) to D#2 (51), are where the 16-pad rack kept them.
export const DRUM_RACK_PAD_COUNT = 128
export const DRUM_RACK_FIRST_NOTE = 36

// The panel shows 16 pads (4 rows of 4 notes) as a window over the 128; it moves one row at a time, so its first note is a multiple of 4.
export const DRUM_RACK_WINDOW_PADS = 16
export const DRUM_RACK_WINDOW_ROW = 4
export const DRUM_RACK_MAX_WINDOW_START = DRUM_RACK_PAD_COUNT - DRUM_RACK_WINDOW_PADS
export const DRUM_RACK_MAX_DECODED_BYTES = 64 * 1024 * 1024

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function readFiniteNumber(value: JsonValue | undefined): number | undefined {
  return isJsonNumber(value) && Number.isFinite(value) ? value : undefined
}

function normalizeEnvelopeMode(value: JsonValue | undefined): SamplerEnvelopeMode {
  return value === 'gate' ? 'gate' : 'trigger'
}

function normalizePadSample(input: JsonValue | undefined): DrumRackPadSample | undefined {
  const value = isJsonObject(input) ? input : undefined
  const source = value && isJsonObject(value.source) ? value.source : undefined

  const metadata = normalizeAudioSourceMetadataPatch({
    assetKey: value && isJsonString(value.assetKey) ? value.assetKey : undefined,
    sourceKind: value && isJsonString(value.sourceKind) ? value.sourceKind : undefined,
    durationSec: readFiniteNumber(source?.durationSec),
    sampleRate: readFiniteNumber(source?.sampleRate),
    channelCount: readFiniteNumber(source?.channelCount),
  })

  const url = value && isJsonString(value.url) ? value.url : undefined

  if (
    metadata.assetKey === undefined
    || url === undefined
    || metadata.sourceKind === undefined
    || metadata.durationSec === undefined
    || metadata.sampleRate === undefined
    || metadata.channelCount === undefined
  ) {
    return undefined
  }

  const name = value && isJsonString(value.name) && value.name ? value.name : undefined

  return {
    assetKey: metadata.assetKey,
    url,
    name,
    sourceKind: metadata.sourceKind,
    source: {
      durationSec: metadata.durationSec,
      sampleRate: metadata.sampleRate,
      channelCount: metadata.channelCount,
    },
  }
}

export function createDefaultDrumRackPad(index: number): DrumRackPadParams {
  return {
    id: `pad-${index}`,
    note: index,
    gain: 1,
    pan: 0,
    transpose: 0,
    startSec: 0,
    mute: false,
    chokeGroup: 0,
    envelopeMode: 'trigger',
  }
}

export function createDefaultDrumRackParams(): DrumRackParams {
  const pads = Array.from({ length: DRUM_RACK_PAD_COUNT }, (_, index) => createDefaultDrumRackPad(index))

  return {
    pads,
    interpolation: 'good',
    selectedPadId: pads[DRUM_RACK_FIRST_NOTE]?.id,
  }
}

export function getMidiNoteLabel(note: number): string {
  const noteName = NOTE_NAMES[((note % 12) + 12) % 12]
  const octave = Math.floor(note / 12) - 1

  return `${noteName}${octave}`
}

export function getDrumRackPadNoteLabel(note: number): string {
  return getMidiNoteLabel(note)
}

// The window start that shows `note`: `current` when it already does, else the row holding the note at the window's bottom.
export function getDrumRackWindowStart(note: number, current: number): number {
  if (note >= current && note < current + DRUM_RACK_WINDOW_PADS) return current

  return Math.min(DRUM_RACK_MAX_WINDOW_START, Math.floor(note / DRUM_RACK_WINDOW_ROW) * DRUM_RACK_WINDOW_ROW)
}

// The window's pads as Live lays them out: the highest row first, each row left to right.
export function getDrumRackWindowPads(params: DrumRackParams, start: number): DrumRackPadParams[] {
  const rows = Array.from({ length: DRUM_RACK_WINDOW_PADS / DRUM_RACK_WINDOW_ROW }, (_, row) => start + row * DRUM_RACK_WINDOW_ROW)

  return rows.reverse().flatMap((first) => params.pads.slice(first, first + DRUM_RACK_WINDOW_ROW))
}

export function findDrumRackPadByNote(params: DrumRackParams, note: number): DrumRackPadParams | undefined {
  const pad = params.pads[note]

  return pad?.note === note ? pad : undefined
}

export function assignSampleToDrumRackPad(
  params: DrumRackParams,
  padId: string,
  sample: DrumRackSampleAssignment,
): DrumRackParams {
  if (!params.pads.some((pad) => pad.id === padId)) return params

  return {
    ...params,
    pads: params.pads.map((pad) => (
      pad.id === padId
        ? {
          ...pad,
          name: sample.name ?? pad.name,
          sample: {
            assetKey: sample.assetKey,
            url: sample.url,
            name: sample.name,
            sourceKind: sample.sourceKind,
            source: sample.source,
          },
        }
        : pad
    )),
    selectedPadId: padId,
  }
}

export function normalizeDrumRackParams(input: DrumRackParamsInput): DrumRackParams {
  const defaults = createDefaultDrumRackParams()
  const inputValue = isJsonObject(input) ? input : {}
  const inputPads = Array.isArray(inputValue.pads) ? inputValue.pads : []

  const pads = defaults.pads.map((defaultPad, index) => {
    const inputPad = isJsonObject(inputPads[index]) ? inputPads[index] : undefined
    const sample = normalizePadSample(inputPad?.sample)
    const startSec = Math.max(0, readFiniteNumber(inputPad?.startSec) ?? defaultPad.startSec)
    const rawEndSec = readFiniteNumber(inputPad?.endSec)
    const endSec = rawEndSec !== undefined && rawEndSec > startSec ? rawEndSec : undefined

    return {
      ...defaultPad,
      name: isJsonString(inputPad?.name) && inputPad.name ? inputPad.name : undefined,
      sample,
      gain: clamp(readFiniteNumber(inputPad?.gain) ?? defaultPad.gain, 0, 2),
      pan: clamp(readFiniteNumber(inputPad?.pan) ?? defaultPad.pan, -1, 1),
      transpose: Math.round(clamp(readFiniteNumber(inputPad?.transpose) ?? defaultPad.transpose, -48, 48)),
      startSec,
      endSec,
      mute: isJsonBoolean(inputPad?.mute) ? inputPad.mute : defaultPad.mute,
      chokeGroup: Math.round(clamp(readFiniteNumber(inputPad?.chokeGroup) ?? defaultPad.chokeGroup, 0, 16)),
      envelopeMode: normalizeEnvelopeMode(inputPad?.envelopeMode),
    }
  })

  const selectedPadId = isJsonString(inputValue.selectedPadId) && pads.some((pad) => pad.id === inputValue.selectedPadId)
    ? inputValue.selectedPadId
    : defaults.selectedPadId

  return { pads, interpolation: normalizeSamplerInterpolation(inputValue.interpolation), selectedPadId }
}

/** The v1 -> v2 step: every pad plays its sample out (Trigger). */
export const migrateDrumRackParamsV1 = (params: JsonValue): JsonValue => (
  isJsonObject(params) && Array.isArray(params.pads)
    ? { ...params, pads: params.pads.map((pad) => (isJsonObject(pad) ? { envelopeMode: 'trigger', ...pad } : pad)) }
    : params
)

/** The v2 -> v3 step: the rack reads with Good interpolation, the new default. */
export const migrateDrumRackParamsV2 = (params: JsonValue): JsonValue => (
  isJsonObject(params) ? { interpolation: 'good', ...params } : params
)

/** The v3 -> v4 step: the rack has 128 pads, pad i on note i, so the 16 stored pads (notes 36 to 51, in order) move to index 36 and on. */
export const migrateDrumRackParamsV3 = (params: JsonValue): JsonValue => (
  isJsonObject(params) && Array.isArray(params.pads)
    ? { ...params, pads: [...Array.from({ length: DRUM_RACK_FIRST_NOTE }, () => ({})), ...params.pads] }
    : params
)

export function serializeDrumRackParams(params: DrumRackParams): string {
  return JSON.stringify(params)
}
