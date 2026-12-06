import { describe, expect, it } from 'bun:test'
import { automationTargetKey, type AutomationEnvelope } from '@daw-browser/shared'
import type { Clip, Track } from '@daw-browser/timeline-core/types'
import { retempoAutomationPoints, retempoClip } from '@daw-browser/timeline-core/retempo'
import { clipsFingerprint, lockedInputsFingerprint, type LockedInputsFingerprintInput } from './track-freeze-fingerprint'

const envelope = (trackId: string | undefined, parameterId: string, overrides: Partial<AutomationEnvelope> = {}): AutomationEnvelope => {
  const target = trackId ? { kind: 'track' as const, trackId } : { kind: 'master' as const }

  return {
    id: `env-${trackId}-${parameterId}`,
    projectId: 'project-1',
    target,
    targetKey: automationTargetKey(target, parameterId),
    parameterId,
    enabled: true,
    points: [{ id: 'p1', timeSec: 1, value: 0.5, interpolation: 'linear' }],
    updatedAt: 1,
    ...overrides,
  }
}

const track: Track = { id: 't1', name: 'Synth', volume: 0.8, clips: [], kind: 'instrument' }

const base = (): LockedInputsFingerprintInput => ({
  track,
  bpm: 120,
  devices: {
    instances: [
      { id: 'fx-1', kind: 'reverb', bypassed: false, params: { decay: 2 } },
      { id: 'fx-2', kind: 'delay', bypassed: false, params: { time: 0.25 } },
    ],
    arp: { enabled: true, style: 'up' },
    instrument: { kind: 'synth', params: { cutoff: 800 } },
  },
  automationEnvelopes: [envelope('t1', 'utility.gainDb')],
  sidechainSources: [{ sourceTrackId: 't2', effectInstanceId: 'fx-1', lockedInputsFingerprint: 'source-fp' }],
  sampleAssetHashes: { 'sample-a': 'hash-a' },
  vst3: [{ instanceId: 'vst-1', pluginId: 'plugin', bundleFingerprint: 'bundle', stateSha256: 'state' }],
  render: { sampleRate: 48_000, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } },
})

const fingerprint = (change: (input: LockedInputsFingerprintInput) => LockedInputsFingerprintInput) => (
  lockedInputsFingerprint(change(base()))
)

describe('lockedInputsFingerprint', () => {
  it('is a stable sha256 hex string', () => {
    expect(lockedInputsFingerprint(base())).toMatch(/^[a-f0-9]{64}$/)
    expect(lockedInputsFingerprint(base())).toBe(lockedInputsFingerprint(base()))
  })

  const locked: [string, (input: LockedInputsFingerprintInput) => LockedInputsFingerprintInput][] = [
    ['effect parameter', (input) => ({ ...input, devices: { ...input.devices, instances: [{ id: 'fx-1', kind: 'reverb', bypassed: false, params: { decay: 3 } }, ...input.devices.instances.slice(1)] } })],
    ['effect bypass', (input) => ({ ...input, devices: { ...input.devices, instances: [{ id: 'fx-1', kind: 'reverb', bypassed: true, params: { decay: 2 } }, ...input.devices.instances.slice(1)] } })],
    ['effect order', (input) => ({ ...input, devices: { ...input.devices, instances: [...input.devices.instances].reverse() } })],
    ['arp', (input) => ({ ...input, devices: { ...input.devices, arp: { enabled: true, style: 'down' } } })],
    ['instrument', (input) => ({ ...input, devices: { ...input.devices, instrument: { kind: 'synth', params: { cutoff: 900 } } } })],
    ['track kind', (input) => ({ ...input, track: { ...input.track, kind: 'audio' } })],
    ['device automation point', (input) => ({ ...input, automationEnvelopes: [envelope('t1', 'utility.gainDb', { points: [{ id: 'p1', timeSec: 1, value: 0.6, interpolation: 'linear' }] })] })],
    ['device automation time', (input) => ({ ...input, automationEnvelopes: [envelope('t1', 'utility.gainDb', { points: [{ id: 'p1', timeSec: 1.5, value: 0.5, interpolation: 'linear' }] })] })],
    ['device automation interpolation', (input) => ({ ...input, automationEnvelopes: [envelope('t1', 'utility.gainDb', { points: [{ id: 'p1', timeSec: 1, value: 0.5, interpolation: 'hold' }] })] })],
    ['device automation enabled', (input) => ({ ...input, automationEnvelopes: [envelope('t1', 'utility.gainDb', { enabled: false })] })],
    ['added device automation', (input) => ({ ...input, automationEnvelopes: [...input.automationEnvelopes, envelope('t1', 'utility.width')] })],
    ['sidechain source fingerprint', (input) => ({ ...input, sidechainSources: [{ sourceTrackId: 't2', effectInstanceId: 'fx-1', lockedInputsFingerprint: 'changed' }] })],
    ['sidechain source removed', (input) => ({ ...input, sidechainSources: [] })],
    ['sample asset hash', (input) => ({ ...input, sampleAssetHashes: { 'sample-a': 'hash-b' } })],
    ['VST3 bundle', (input) => ({ ...input, vst3: [{ instanceId: 'vst-1', pluginId: 'plugin', bundleFingerprint: 'other', stateSha256: 'state' }] })],
    ['VST3 state', (input) => ({ ...input, vst3: [{ instanceId: 'vst-1', pluginId: 'plugin', bundleFingerprint: 'bundle', stateSha256: 'other' }] })],
    ['VST3 state removed', (input) => ({ ...input, vst3: [{ instanceId: 'vst-1', pluginId: 'plugin', bundleFingerprint: 'bundle' }] })],
    ['render tail', (input) => ({ ...input, render: { ...input.render, tail: { ...input.render.tail, maximumSec: 5 } } })],
    ['render sample rate', (input) => ({ ...input, render: { ...input.render, sampleRate: 44_100 } })],
  ]

  for (const [name, change] of locked) {
    it(`changes when the ${name} changes`, () => {
      expect(fingerprint(change)).not.toBe(lockedInputsFingerprint(base()))
    })
  }

  const unlocked: [string, (input: LockedInputsFingerprintInput) => LockedInputsFingerprintInput][] = [
    ['volume', (input) => ({ ...input, track: { ...input.track, volume: 0.1 } })],
    ['pan', (input) => ({ ...input, track: { ...input.track, pan: -0.5 } })],
    ['pan automation', (input) => ({ ...input, automationEnvelopes: [...input.automationEnvelopes, envelope('t1', 'pan')] })],
    ['mute', (input) => ({ ...input, track: { ...input.track, muted: true } })],
    ['solo', (input) => ({ ...input, track: { ...input.track, soloed: true } })],
    ['sends', (input) => ({ ...input, track: { ...input.track, sends: [{ targetId: 'r1', amount: 0.5 }] } })],
    ['output and group', (input) => ({ ...input, track: { ...input.track, outputTargetId: 'g1', groupId: 'g1' } })],
    ['name and colour', (input) => ({ ...input, track: { ...input.track, name: 'Renamed', color: '#fff' } })],
    ['clips', (input) => ({ ...input, track: { ...input.track, clips: [{ id: 'c1', name: 'c', startSec: 0, duration: 1, color: '#000' }] } })],
    ['volume automation', (input) => ({ ...input, automationEnvelopes: [...input.automationEnvelopes, envelope('t1', 'volume')] })],
    ['other track and master automation', (input) => ({ ...input, automationEnvelopes: [...input.automationEnvelopes, envelope('t2', 'utility.gainDb'), envelope(undefined, 'utility.gainDb')] })],
    ['automation ids and update time', (input) => ({ ...input, automationEnvelopes: [envelope('t1', 'utility.gainDb', { id: 'other', updatedAt: 99, points: [{ id: 'other-point', timeSec: 1, value: 0.5, interpolation: 'linear' }] })] })],
    ['envelope order', (input) => ({ ...input, automationEnvelopes: [envelope('t1', 'utility.width'), ...input.automationEnvelopes] })],
  ]

  for (const [name, change] of unlocked) {
    it(`does not change when the ${name} changes`, () => {
      const reference = name === 'envelope order'
        ? lockedInputsFingerprint({ ...base(), automationEnvelopes: [...base().automationEnvelopes, envelope('t1', 'utility.width')] })
        : lockedInputsFingerprint(base())

      expect(fingerprint(change)).toBe(reference)
    })
  }

  it('ignores sub-microsecond float noise in automation times', () => {
    const noisy = fingerprint((input) => ({ ...input, automationEnvelopes: [envelope('t1', 'utility.gainDb', { points: [{ id: 'p1', timeSec: 1 + 1e-11, value: 0.5, interpolation: 'linear' }] })] }))

    expect(noisy).toBe(lockedInputsFingerprint(base()))
  })

  it('keeps beat-positioned device automation equal after a tempo rewrite', () => {
    const original = base()
    const points = original.automationEnvelopes[0]?.points ?? []
    const moved = retempoAutomationPoints(points, 120, 90)

    const atOtherTempo = {
      ...original,
      bpm: 90,
      automationEnvelopes: [{ ...original.automationEnvelopes[0]!, points: moved }],
    }

    expect(lockedInputsFingerprint(atOtherTempo)).toBe(lockedInputsFingerprint(original))
  })
})

const clip = (overrides: Partial<Clip> = {}): Clip => ({ id: 'c1', name: 'Clip', startSec: 2, duration: 4, color: '#888', ...overrides })

describe('clipsFingerprint', () => {
  const reference = clipsFingerprint([clip(), clip({ id: 'c2', startSec: 10 })], 120)

  it('is a stable sha256 hex string that ignores clip order', () => {
    expect(reference).toMatch(/^[a-f0-9]{64}$/)
    expect(clipsFingerprint([clip({ id: 'c2', startSec: 10 }), clip()], 120)).toBe(reference)
  })

  const changes: [string, Partial<Clip>][] = [
    ['id', { id: 'renamed' }],
    ['history reference', { historyRef: 'h1' }],
    ['start', { startSec: 3 }],
    ['duration', { duration: 5 }],
    ['left pad', { leftPadSec: 0.25 }],
    ['buffer offset', { bufferOffsetSec: 1 }],
    ['source asset', { sourceAssetKey: 'asset' }],
    ['gain', { gain: 0.5 }],
    ['fades', { fades: { fadeInSec: 1, fadeOutSec: 0, fadeInCurve: 0, fadeOutCurve: 0 } }],
    ['warp', { audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 100 } }],
    ['MIDI notes', { midi: { wave: 'sine', notes: [{ beat: 0, length: 1, pitch: 60 }] } }],
    ['MIDI offset', { midiOffsetBeats: 2 }],
  ]

  for (const [name, change] of changes) {
    it(`changes when the clip ${name} changes`, () => {
      expect(clipsFingerprint([clip(change), clip({ id: 'c2', startSec: 10 })], 120)).not.toBe(reference)
    })
  }

  it('changes when a clip is added or removed', () => {
    expect(clipsFingerprint([clip()], 120)).not.toBe(reference)
    expect(clipsFingerprint([clip(), clip({ id: 'c2', startSec: 10 }), clip({ id: 'c3' })], 120)).not.toBe(reference)
  })

  it('does not change when only the name or colour changes', () => {
    expect(clipsFingerprint([clip({ name: 'Other', color: '#fff' }), clip({ id: 'c2', startSec: 10 })], 120)).toBe(reference)
  })

  it('keeps beat-positioned clips equal after the shared tempo conversion and detects a real move', () => {
    const original = clip({ startSec: 1.23456789, duration: 2.34567891, midi: { wave: 'sine', notes: [] } })
    const movedAtTempo = { ...original, ...retempoClip(original, 120, 90) }

    expect(clipsFingerprint([movedAtTempo], 90)).toBe(clipsFingerprint([original], 120))
    expect(clipsFingerprint([{ ...movedAtTempo, startSec: movedAtTempo.startSec + 0.1 }], 90)).not.toBe(clipsFingerprint([original], 120))
  })

  it('keeps unwarped audio duration in seconds while its beat-positioned start moves', () => {
    const original = clip({ bufferOffsetSec: 3 })
    const movedAtTempo = { ...original, ...retempoClip(original, 120, 90) }

    expect(clipsFingerprint([movedAtTempo], 90)).toBe(clipsFingerprint([original], 120))
  })
})
