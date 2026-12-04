import { describe, expect, test } from 'bun:test'
import { automationTargetKey, type AutomationEnvelope } from '@daw-browser/shared'
import type { Track, TrackSend } from '@daw-browser/timeline-core/types'
import {
  comparisonDurationSec,
  comparisonSampleRate,
  createComparisonProject,
  PlanarAudioBuffer,
} from './portable-export-comparison-project'
import { compilePortableExportSnapshot } from './portable-export-snapshot'
import { renderThroughExportWorker } from './portable-export-render-harness'

const base = createComparisonProject((planes, sampleRate) => new PlanarAudioBuffer(planes.map((plane) => new Float32Array(plane)), sampleRate), 'automation')
const tone = base.tracks.find((track) => track.id === 'tone')

if (!tone) throw new Error('The comparison project has a tone track.')

const panEnvelope = (): AutomationEnvelope => {
  const target = { kind: 'track', trackId: 'tone' } as const

  return {
    id: 'pan-lane',
    projectId: 'project',
    target,
    targetKey: automationTargetKey(target, 'pan'),
    parameterId: 'pan',
    enabled: true,
    points: [{ id: 'a', timeSec: 0.5, value: -1, interpolation: 'linear' }, { id: 'b', timeSec: 2.5, value: 1, interpolation: 'linear' }],
    updatedAt: 1,
  }
}

const render = async (tracks: Track<AudioBuffer>[], automationEnvelopes: AutomationEnvelope[] = []) => {
  const snapshot = compilePortableExportSnapshot({
    tracks,
    bpm: 120,
    range: { mode: 'custom', startSec: 0, endSec: comparisonDurationSec },
    sampleRateHz: comparisonSampleRate,
    revision: 1,
    epoch: 1,
    firstSequence: 1,
    fx: { masterFxInstances: [], trackFx: {} },
    automationEnvelopes,
  })

  if (!snapshot.supported) throw new Error(snapshot.reasons.join('\n'))

  const rendered = await renderThroughExportWorker(snapshot, {
    sampleRateHz: comparisonSampleRate,
    frameCount: comparisonSampleRate * comparisonDurationSec + snapshot.graphLatencyFrames,
  })

  expect(rendered.failures).toEqual([])

  return rendered.planes.map((plane) => plane.subarray(snapshot.graphLatencyFrames))
}

const rms = (samples: Float32Array, startSec: number, endSec: number) => {
  const window = samples.subarray(Math.round(startSec * comparisonSampleRate), Math.round(endSec * comparisonSampleRate))

  return Math.sqrt(window.reduce((sum, sample) => sum + sample * sample, 0) / window.length)
}

const db = (ratio: number) => 20 * Math.log10(ratio)
const timeout = 120_000

const withPan = (pan: number): Track<AudioBuffer>[] => [{ ...tone, pan }]

describe('offline export applies the Live constant-power pan law', () => {
  test('centre is equal on both channels, hard left silences the right and lifts the left by 3 dB', async () => {
    const [centreLeft, centreRight] = await render(withPan(0))
    const [hardLeft, hardLeftRight] = await render(withPan(-1))
    const [hardRightLeft, hardRight] = await render(withPan(1))
    const centre = rms(centreLeft, 0.2, 2)

    expect(rms(centreRight, 0.2, 2)).toBeCloseTo(centre, 6)
    expect(rms(hardLeftRight, 0.2, 2)).toBeLessThan(1e-6)
    expect(db(rms(hardLeft, 0.2, 2) / centre)).toBeCloseTo(3.01, 1)
    expect(rms(hardRightLeft, 0.2, 2)).toBeLessThan(1e-6)
    expect(db(rms(hardRight, 0.2, 2) / centre)).toBeCloseTo(3.01, 1)
  }, timeout)

  test('a pan automation lane moves the image from left through centre', async () => {
    const [left, right] = await render(withPan(0), [panEnvelope()])

    expect(rms(right, 0.1, 0.4)).toBeLessThan(1e-6)
    expect(rms(left, 1.45, 1.55) / rms(right, 1.45, 1.55)).toBeCloseTo(1, 2)
  }, timeout)
})

describe('a send taps the track before or after its pan', () => {
  const returnTrack: Track<AudioBuffer> = { id: 'return', name: 'Return', volume: 1, clips: [], channelRole: 'return' }
  const sendTo = (tap: TrackSend['tap']): TrackSend[] => [{ targetId: 'return', amount: 1, tap }]

  test('a post-fader send includes the pan and a pre-fader send does not', async () => {
    const post = await render([{ ...tone, pan: -1, sends: sendTo('post-fader') }, returnTrack])
    const pre = await render([{ ...tone, pan: -1, sends: sendTo('pre-fader') }, returnTrack])

    // The direct path is hard left, so only the send can reach the right channel.
    expect(rms(post[1], 0.2, 2)).toBeLessThan(1e-6)
    expect(rms(pre[1], 0.2, 2)).toBeGreaterThan(0.1)
  }, timeout)
})
