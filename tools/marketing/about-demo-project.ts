// Writes the "About page demo" song sketch as a .dawproject archive: File > Import .dawproject opens it as a local project.
// Usage: bun tools/marketing/about-demo-project.ts [outputPath]   (default /tmp/about-demo/About-page-demo.dawproject)
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  PROJECT_MANIFEST_SCHEMA_VERSION,
  automationTargetKey,
  automationValuesVersionStamp,
  createAutomationTarget,
  createDefaultCompressorParams,
  createDefaultDelayParams,
  createDefaultDrumRackParams,
  createDefaultEqParams,
  createDefaultGranularParams,
  createDefaultReverbParams,
  createDefaultSamplerParams,
  createDefaultSaturatorParams,
  createDefaultSynthParams,
  type JsonValue,
} from '@daw-browser/shared'
import { writeStoredZip } from '../../src/lib/project-archive-stream'
import { localEffectParamsVersionStamp } from '../../src/lib/local-effects'

const outputPath = process.argv[2] ?? '/tmp/about-demo/About-page-demo.dawproject'
const now = Date.now()
const bpm = 120
const beatSec = 60 / bpm
const barSec = beatSec * 4
const sampleRate = 44_100
const uuid = () => crypto.randomUUID()

// ---- audio ----------------------------------------------------------------------------------------------------------

const wav = (channels: Float32Array[]) => {
  const frames = channels[0].length
  const bytes = new Uint8Array(44 + frames * channels.length * 2)
  const view = new DataView(bytes.buffer)
  const text = (offset: number, value: string) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)))
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels.length, true)
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels.length * 2, true)
  view.setUint16(32, channels.length * 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, frames * channels.length * 2, true)

  for (let frame = 0; frame < frames; frame++) {
    channels.forEach((channel, index) => view.setInt16(44 + (frame * channels.length + index) * 2, Math.max(-1, Math.min(1, channel[frame])) * 32767, true))
  }

  return bytes
}

const render = (seconds: number, voice: (time: number, index: number) => number) => Float32Array.from({ length: Math.round(seconds * sampleRate) }, (_, index) => voice(index / sampleRate, index))
let noiseSeed = 7
const noise = () => ((noiseSeed = (noiseSeed * 1664525 + 1013904223) >>> 0) / 0x80000000) - 1
const midiHz = (note: number) => 440 * 2 ** ((note - 69) / 12)

const kick = render(0.45, (t) => Math.sin(2 * Math.PI * (48 * t + 70 * (1 - Math.exp(-t * 30)) / 30)) * Math.exp(-t * 9) * 0.95)
const snare = render(0.3, (t) => (noise() * 0.7 + Math.sin(2 * Math.PI * 190 * t) * 0.5) * Math.exp(-t * 16) * 0.8)
const clap = render(0.28, (t) => noise() * Math.exp(-t * 18) * (0.6 + 0.4 * Math.sin(t * 260)) * 0.7)
let previousNoise = 0

const hat = render(0.12, (t) => { const value = noise(); const high = value - previousNoise; previousNoise = value;

 return high * Math.exp(-t * 55) * 0.6 })

// Plucked string by Karplus-Strong, rooted on C4.
const pluck = (() => {
  const period = Math.round(sampleRate / midiHz(60))
  const buffer = Array.from({ length: period }, () => noise())
  let cursor = 0

  return render(1.6, () => { const value = buffer[cursor]; buffer[cursor] = (buffer[cursor] + buffer[(cursor + 1) % period]) * 0.4985; cursor = (cursor + 1) % period;

 return value * 0.8 })
})()

// Four-bar pad: Am, F, C, G as detuned saws, slow swell per chord, slightly different phase per side.
const chords = [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]]

const padChannel = (offset: number) => {
  let low = 0

  return render(barSec * 4, (t) => {
    const chord = chords[Math.min(3, Math.floor(t / barSec))]
    const local = t % barSec
    const envelope = Math.min(1, local / 0.6) * Math.min(1, (barSec - local) / 0.5)
    const raw = chord.reduce((sum, note) => sum + [-6, 0, 6].reduce((inner, cents) => inner + (((t * midiHz(note) * 2 ** (cents / 1200) + offset) % 1) * 2 - 1), 0), 0) / 9
    low += (raw - low) * 0.09

    return low * envelope * 0.55
  })
}

const audioAssets = [
  { name: 'Kick.wav', channels: [kick] },
  { name: 'Snare.wav', channels: [snare] },
  { name: 'Clap.wav', channels: [clap] },
  { name: 'Hat.wav', channels: [hat] },
  { name: 'Pluck C4.wav', channels: [pluck] },
  { name: 'Pad loop.wav', channels: [padChannel(0), padChannel(0.31)] },
].map((asset) => ({ ...asset, id: 'asset:' + uuid(), bytes: wav(asset.channels), durationSec: asset.channels[0].length / sampleRate }))

const assetByName = (name: string) => {
  const asset = audioAssets.find((candidate) => candidate.name === name)

  if (!asset) throw new Error('Unknown asset ' + name)

  return asset
}

const sampleRef = (name: string) => {
  const asset = assetByName(name)

  return { assetKey: asset.id, url: 'local-asset:' + asset.id, name: asset.name, sourceKind: 'upload', source: { durationSec: asset.durationSec, sampleRate, channelCount: asset.channels.length } }
}

// ---- project rows ---------------------------------------------------------------------------------------------------

const entities: { kind: string; id: string; value: JsonValue; updatedAt: number }[] = []
const projectState: { key: string; value: JsonValue; updatedAt: number }[] = []
const put = (kind: string, id: string, value: JsonValue) => entities.push({ kind, id, value, updatedAt: now })

type Note = { beat: number; pitch: number; length: number; velocity: number }

const note = (beat: number, pitch: number, length: number, velocity = 0.8): Note => ({ beat, pitch, length, velocity })

type ClipPlan = { bar: number; bars: number; name: string; notes?: Note[]; audio?: string }

type TrackPlan = {
  name: string
  color: string
  role?: 'track' | 'return'
  kind?: 'audio' | 'instrument'
  volume?: number
  instrument?: { kind: 'synth'; params: JsonValue } | { kind: 'drum-rack'; params: JsonValue } | { kind: 'sampler'; params: JsonValue } | { kind: 'granular'; params: JsonValue }
  effects?: { effect: string; params: JsonValue }[]
  sends?: { to: string; amount: number }[]
  clips: ClipPlan[]
}

const synth = (overrides: { wave?: string; wave2?: string; cutoff: number; octave?: number; attack?: number; release?: number; resonance?: number; sustain?: number }): JsonValue => {
  const params = createDefaultSynthParams()

  return {
    ...params,
    oscillators: [
      { ...params.oscillators[0], wave: overrides.wave ?? 'sawtooth', octave: overrides.octave ?? 0 },
      { ...params.oscillators[1], wave: overrides.wave2 ?? overrides.wave ?? 'sawtooth', octave: overrides.octave ?? 0 },
    ],
    ampEnvelope: { ...params.ampEnvelope, attackSec: overrides.attack ?? 0.005, releaseSec: overrides.release ?? 0.18, sustain: overrides.sustain ?? 0.8 },
    filter: { ...params.filter, frequencyHz: overrides.cutoff, resonance: overrides.resonance ?? 0.12, envelopeAmountOctaves: 1.5 },
  }
}

const drumRack = (): JsonValue => {
  const params = createDefaultDrumRackParams()
  const assign = new Map([[36, 'Kick.wav'], [38, 'Snare.wav'], [39, 'Clap.wav'], [42, 'Hat.wav']])

  return { ...params, pads: params.pads.map((pad) => assign.has(pad.note) ? { ...pad, sample: sampleRef(assign.get(pad.note) ?? '') } : pad) }
}

const zone = (name: string) => ({
  id: 'zone-0', sample: sampleRef(name), keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127, rootNote: 60, tuneCents: 0, gain: 1, pan: 0,
  roundRobinGroup: 0, roundRobinIndex: 0, playbackMode: 'one-shot', startSec: 0, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'trigger',
})

const loopOf = (pattern: Note[], bars: number) => Array.from({ length: bars }, (_, bar) => pattern.map((entry) => ({ ...entry, beat: entry.beat + bar * 4 }))).flat()
const chordNotes = (chord: number[], beat: number, length: number, velocity = 0.7) => chord.map((pitch) => note(beat, pitch, length, velocity))
const roots = [33, 29, 36, 31]

const beatA: Note[] = [
  ...[0, 1.75, 2.5].map((beat) => note(beat, 36, 0.25, 0.95)),
  ...[1, 3].map((beat) => note(beat, 38, 0.25, 0.9)),
  ...Array.from({ length: 8 }, (_, index) => note(index * 0.5, 42, 0.25, index % 2 ? 0.45 : 0.7)),
]

const beatB: Note[] = [...beatA, note(3.5, 39, 0.25, 0.7), note(3.75, 38, 0.25, 0.6), note(2, 38, 0.25, 0.5)]
const bassLine = [0, 1, 2, 3].flatMap((bar) => [note(bar * 4, roots[bar], 0.75, 0.9), note(bar * 4 + 1.5, roots[bar], 0.5, 0.7), note(bar * 4 + 2, roots[bar] + 12, 0.75, 0.75), note(bar * 4 + 3.5, roots[bar], 0.5, 0.8)])
const keyChords = chords.flatMap((chord, bar) => [...chordNotes(chord, bar * 4, 1.25), ...chordNotes(chord, bar * 4 + 1.5, 0.75, 0.55), ...chordNotes(chord, bar * 4 + 2.5, 1.25, 0.65)])
const hook: Note[] = [[0, 72, 1], [1, 74, 0.5], [1.5, 76, 1.5], [3, 74, 0.5], [3.5, 72, 0.5], [4, 69, 1], [5, 72, 0.5], [5.5, 74, 1.5], [7, 72, 1], [8, 67, 1], [9, 69, 0.5], [9.5, 72, 1.5], [11, 74, 1], [12, 76, 1.5], [13.5, 74, 0.5], [14, 72, 1], [15, 69, 1]].map(([beat, pitch, length]) => note(beat, pitch, length, 0.8))
const pluckLine = chords.flatMap((chord, bar) => Array.from({ length: 8 }, (_, step) => note(bar * 4 + step * 0.5, chord[step % 3] + 12, 0.4, step % 4 === 0 ? 0.9 : 0.6)))
const cloud = chords.flatMap((chord, bar) => [note(bar * 4, chord[0] + 12, 3.8, 0.7)])

const bars = (list: number[], bars: number, name: string, notes?: Note[]): ClipPlan[] => list.map((bar) => ({ bar, bars, name, notes }))

const tracks: TrackPlan[] = [
  { name: 'Drums', color: '#f59e0b', kind: 'instrument', volume: 0.95, instrument: { kind: 'drum-rack', params: drumRack() }, effects: [{ effect: 'compressor', params: { ...createDefaultCompressorParams(), thresholdDb: -18, ratio: 3 } }],
    clips: [...bars([1, 5, 13], 4, 'Beat', loopOf(beatA, 4)), ...bars([9], 4, 'Beat fill', loopOf(beatB, 4))] },
  { name: 'Bass', color: '#3b82f6', kind: 'instrument', volume: 0.9, instrument: { kind: 'synth', params: synth({ wave: 'sawtooth', wave2: 'square', octave: -1, cutoff: 700 }) },
    effects: [{ effect: 'saturator', params: createDefaultSaturatorParams() }, { effect: 'eq', params: createDefaultEqParams() }], clips: bars([5, 9, 13], 4, 'Sub line', bassLine) },
  { name: 'Keys', color: '#a78bfa', kind: 'instrument', volume: 0.8, instrument: { kind: 'synth', params: synth({ wave: 'triangle', wave2: 'sawtooth', cutoff: 3800, attack: 0.02, release: 0.5 }) },
    effects: [{ effect: 'eq', params: createDefaultEqParams() }, { effect: 'delay', params: createDefaultDelayParams() }], sends: [{ to: 'A Reverb', amount: 0.35 }], clips: [...bars([1, 5], 4, 'Chords', keyChords), ...bars([13], 4, 'Chords', keyChords)] },
  { name: 'Lead', color: '#ec4899', kind: 'instrument', volume: 0.75, instrument: { kind: 'synth', params: synth({ wave: 'square', wave2: 'sawtooth', cutoff: 5200, attack: 0.01, release: 0.3, resonance: 0.2 }) },
    effects: [{ effect: 'delay', params: createDefaultDelayParams() }], sends: [{ to: 'A Reverb', amount: 0.5 }], clips: bars([9, 13], 4, 'Hook', hook) },
  { name: 'Pluck', color: '#10b981', kind: 'instrument', volume: 0.8, instrument: { kind: 'sampler', params: { ...createDefaultSamplerParams(), zones: [zone('Pluck C4.wav')] } }, sends: [{ to: 'A Reverb', amount: 0.25 }], clips: bars([5, 9], 4, 'Pluck arp', pluckLine) },
  { name: 'Texture', color: '#14b8a6', kind: 'instrument', volume: 0.6, instrument: { kind: 'granular', params: { ...createDefaultGranularParams(), zone: zone('Pluck C4.wav'), grainSizeMs: 120, densityHz: 18, position: 0.35 } }, clips: [{ bar: 1, bars: 4, name: 'Cloud', notes: cloud }, { bar: 5, bars: 4, name: 'Cloud', notes: cloud }] },
  { name: 'Pad loop', color: '#94a3b8', kind: 'audio', volume: 0.7, effects: [{ effect: 'eq', params: createDefaultEqParams() }], clips: [1, 5, 9, 13].map((bar) => ({ bar, bars: 4, name: 'Pad loop', audio: 'Pad loop.wav' })) },
  { name: 'A Reverb', color: '#eab308', role: 'return', kind: 'audio', volume: 0.85, effects: [{ effect: 'reverb', params: { ...createDefaultReverbParams(), wet: 1, decaySec: 3.2 } }], clips: [] },
]

const trackIds = new Map(tracks.map((track) => [track.name, 'track:' + uuid()]))
const trackId = (name: string) => trackIds.get(name) ?? ''

tracks.forEach((track, index) => {
  const id = trackId(track.name)

  put('track', id, {
    id, historyRef: id, name: track.name, index, volume: track.volume ?? 1, pan: 0, muted: false, soloed: false, kind: track.kind ?? 'instrument',
    channelRole: track.role ?? 'track', color: track.color,
    sends: (track.sends ?? []).map((send) => ({ targetId: trackId(send.to), amount: send.amount })), createdAt: now, updatedAt: now,
  })

  if (track.instrument) {
    const instanceId = 'instrument:' + uuid()
    const params = { kind: track.instrument.kind, instanceId, params: track.instrument.params }
    put('effect', id + ':instrument', { id: id + ':instrument', targetId: id, effect: 'instrument', params, updatedAt: now, ...localEffectParamsVersionStamp('instrument', params) })
  }

  track.effects?.forEach((effect, effectIndex) => {
    const instanceId = 'audio-effect:' + uuid()
    const rowId = id + ':effect:' + instanceId
    put('effect', rowId, { id: rowId, targetId: id, effect: effect.effect, instanceId, params: effect.params, index: effectIndex, updatedAt: now, ...localEffectParamsVersionStamp(effect.effect, effect.params) })
  })

  track.clips.forEach((clip) => {
    const clipId = 'clip:' + uuid()
    const audio = clip.audio ? assetByName(clip.audio) : undefined

    put('clip', clipId, {
      id: clipId, trackId: id, historyRef: clipId, name: clip.name, startSec: (clip.bar - 1) * barSec, duration: clip.bars * barSec, color: track.color, controlColorExplicit: true,
      ...(audio
        ? { sourceAssetId: audio.id, sourceAssetKey: audio.id, sourceKind: 'upload', sourceDurationSec: audio.durationSec, sourceSampleRate: sampleRate, sourceChannelCount: audio.channels.length, leftPadSec: 0, bufferOffsetSec: 0, gain: 1 }
        : { midi: { wave: 'sawtooth', notes: clip.notes ?? [] }, midiOffsetBeats: 0 }),
      createdAt: now, updatedAt: now,
    })
  })
})

// Pad fades in over the first bar of the song.
{
  const target = createAutomationTarget({ kind: 'track', trackId: trackId('Pad loop') })
  const id = automationTargetKey(target, 'volume')

  put('automation-envelope', id, {
    id, projectId: 'project', target, targetKey: id, parameterId: 'volume', enabled: true, updatedAt: now,
    points: [{ id: 'p1', timeSec: 0, value: 0.15, interpolation: 'linear' }, { id: 'p2', timeSec: barSec * 2, value: 1, interpolation: 'linear' }, { id: 'p3', timeSec: barSec * 12, value: 1, interpolation: 'linear' }, { id: 'p4', timeSec: barSec * 16, value: 0.35, interpolation: 'linear' }],
    ...automationValuesVersionStamp('volume'),
  })
}

;

[['Intro', 0], ['Verse', 4], ['Hook', 8], ['Outro', 12]].forEach(([name, bar]) => put('locator', 'locator:' + name, { id: 'locator:' + name, timeSec: Number(bar) * barSec, name: String(name) }))

const name = 'About page demo'

projectState.push(
  { key: 'control-project-metadata', value: { version: 1, name, updatedAt: now, timeSignature: { numerator: 4, denominator: 4 } }, updatedAt: now },
  { key: 'bpm', value: bpm, updatedAt: now },
  { key: 'loop', value: { enabled: true, startSec: barSec * 4, endSec: barSec * 8 }, updatedAt: now },
  { key: 'projectMix', value: { masterVolume: 1 }, updatedAt: now },
)

const manifest = {
  schemaVersion: PROJECT_MANIFEST_SCHEMA_VERSION, projectId: 'project:' + uuid(), name, mode: 'backup', updatedAt: now,
  entityCount: entities.length, assetCount: audioAssets.length, entities,
  assets: audioAssets.map((asset) => ({
    id: asset.id, name: asset.name, mimeType: 'audio/wav', sizeBytes: asset.bytes.length, storagePath: asset.name, sourceKind: 'upload', contentHash: new Bun.CryptoHasher('sha256').update(asset.bytes).digest('hex'),
    durationSec: asset.durationSec, sampleRate, channelCount: asset.channels.length, createdAt: now, updatedAt: now,
  })),
  projectState, syncState: [], externalPluginArtifacts: [],
}

const chunks: ArrayBuffer[] = []

await writeStoredZip([
  { name: 'manifest.json', file: new Blob([JSON.stringify(manifest)]) },
  ...audioAssets.map((asset) => ({ name: 'assets/' + asset.id + '/' + asset.name, file: new Blob([asset.bytes]) })),
], (chunk) => { chunks.push(chunk.slice().buffer) })

await mkdir(dirname(outputPath), { recursive: true })

await Bun.write(outputPath, new Blob(chunks))

console.log('Wrote ' + outputPath + ' (' + entities.length + ' rows, ' + audioAssets.length + ' assets)')
