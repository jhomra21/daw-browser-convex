// Page side of the device tap E2E (driver: device-tap.browser.test.ts). The production portable controller plays two instrument
// tracks through the real worklet and WASM core: a Synth into a Gate and a Compressor, and a sampled Drum Rack. It subscribes
// the way the device panel does, and records what the core measures with the transport playing and then with it stopped.
import { createDefaultCompressorParams, createDefaultDrumRackParams, createDefaultGateParams, createDefaultSynthParams } from '@daw-browser/shared'
import type { SamplerZone } from '@daw-browser/shared'
import { deviceInstanceId } from '@daw-browser/audio-engine/device-tap'
import type { DeviceChainLevels, InstrumentActivity } from '@daw-browser/audio-engine/device-tap'
import type { AudioEffectRuntimeInstance } from '@daw-browser/audio-engine/audio-engine'
import { compileLivePlaybackSnapshot, type LivePlaybackTransport } from '~/lib/live-playback-snapshot'
import { createPortableBrowserPlaybackController } from '~/lib/portable-browser-playback-controller'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'

const sampleRate = 48_000
const padNote = 36
const beats = 16

const notes = (pitch: number) => Array.from({ length: beats }, (_, beat) => ({ id: `n${pitch}-${beat}`, beat, length: 0.5, pitch, velocity: 1 }))

const clipOf = (pitch: number): RuntimeTrack['clips'][number] => ({
  id: `clip-${pitch}`, name: 'Notes', color: '#888', startSec: 0, duration: beats / 2, midiOffsetBeats: 0,
  midi: { wave: 'sine', notes: notes(pitch), cc: [], mappings: [] },
})

const tracks: RuntimeTrack[] = [
  { id: 'synth', kind: 'instrument', name: 'Synth', volume: 1, clips: [clipOf(60)] },
  { id: 'drums', kind: 'instrument', name: 'Drums', volume: 1, clips: [clipOf(padNote)] },
]

const effects: AudioEffectRuntimeInstance[] = [
  { id: 'gate-1', kind: 'gate', params: { version: 1, state: createDefaultGateParams() } },
  { id: 'compressor-1', kind: 'compressor', params: { ...createDefaultCompressorParams(), thresholdDb: -50, ratio: 8 } },
]

const sampleBuffer = (context: AudioContext) => {
  const buffer = context.createBuffer(2, sampleRate * 8, sampleRate)

  for (let channel = 0; channel < 2; channel += 1) buffer.getChannelData(channel).fill(0.25)

  return buffer
}

const drumRackFx = (context: AudioContext) => {
  const sample: SamplerZone['sample'] = { assetKey: 'device-tap-pad', url: '/pad.wav', sourceKind: 'upload', source: { durationSec: 8, sampleRate, channelCount: 2 } }
  const defaults = createDefaultDrumRackParams()
  const pad = defaults.pads[padNote]

  if (!pad) throw new Error('The default Drum Rack has no pad on its first note.')

  return {
    instances: [],
    instrument: { kind: 'drum-rack' as const, instanceId: 'drums-rack', params: { ...defaults, pads: defaults.pads.map((entry) => entry === pad ? { ...pad, sample, endSec: 8 } : entry) } },
    drumRackBuffers: new Map([[pad.id, { buffer: sampleBuffer(context), sourceStartFrame: 0 }]]),
  }
}

type Observed = { chain: DeviceChainLevels | null; activity: InstrumentActivity | null; chains: number; noteOns: Set<number>; maxReduction: number; maxInputRms: number; maxVoices: number; maxPlayheads: number }

const run = async () => {
  const context = new AudioContext({ latencyHint: 'interactive', sampleRate })
  await context.resume()
  const waiters = new Set<() => void>()

  const compileSnapshot = async (transport: LivePlaybackTransport) => compileLivePlaybackSnapshot({
    revision: 1, bpm: 120, transport, tracks,
    renderState: {
      fx: { masterVolume: 1, masterFxInstances: [], trackFx: {
        synth: { instances: effects, instrument: { kind: 'synth', instanceId: 'synth-1', params: createDefaultSynthParams() } },
        drums: drumRackFx(context),
      } },
      automationEnvelopes: [],
    },
    sidechainRoutes: [],
  })

  const faults: string[] = []
  const controller = createPortableBrowserPlaybackController({ compileSnapshot, getAudioContext: () => context, reportFault: (message) => faults.push(message) })

  // A fixture waits for the page to answer; the product code under test never polls: each wait resolves from a subscription callback.
  const until = (label: string, predicate: () => boolean) => new Promise<void>((resolve, reject) => {
    const check = () => {
      if (!predicate()) return
      waiters.delete(check)
      clearTimeout(timer)
      resolve()
    }

    const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`Timed out waiting for ${label}.`)) }, 15_000)
    waiters.add(check)
    check()
  })

  const watch = (trackId: string) => {
    const seen: Observed = { chain: null, activity: null, chains: 0, noteOns: new Set(), maxReduction: 0, maxInputRms: 0, maxVoices: 0, maxPlayheads: 0 }

    const stopChain = controller.subscribeDeviceChainLevels(trackId, (levels) => {
      seen.chain = levels
      seen.chains += levels ? 1 : 0

      for (const stage of levels?.stages ?? []) {
        seen.maxReduction = Math.max(seen.maxReduction, stage.gainReductionDb)
        seen.maxInputRms = Math.max(seen.maxInputRms, stage.input.rms.left)
      }

      for (const check of [...waiters]) check()
    })

    const stopActivity = controller.subscribeInstrumentActivity(trackId, (activity) => {
      seen.activity = activity

      for (const note of activity?.noteOns ?? []) seen.noteOns.add(note)
      seen.maxVoices = Math.max(seen.maxVoices, activity?.activeVoices ?? 0)
      seen.maxPlayheads = Math.max(seen.maxPlayheads, activity?.playheads.length ?? 0)

      for (const check of [...waiters]) check()
    })

    return { seen, stop: () => { stopChain(); stopActivity() } }
  }

  const transport = (state: LivePlaybackTransport['state']): LivePlaybackTransport => ({ state, playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 })
  const results: Record<string, boolean> = {}

  // 1. Transport playing: the Synth chain, then the Drum Rack.
  if (await controller.start(transport('playing')) !== 'started') throw new Error(`The portable controller did not start: ${faults.join(' | ')}`)
  const gate = deviceInstanceId('gate-1')
  const compressor = deviceInstanceId('compressor-1')
  const synth = watch('synth')
  await until('synth chain with both stages', () => (synth.seen.chain?.stages.length ?? 0) === 2 && synth.seen.maxReduction > 0 && synth.seen.maxVoices > 0)
  const [first, second] = synth.seen.chain?.stages ?? []
  const playingSynth = { stages: synth.seen.chain?.stages.map((stage) => stage.instanceId), maxReduction: synth.seen.maxReduction, maxInputRms: synth.seen.maxInputRms, voices: synth.seen.maxVoices }
  results['playing: the chain reports the gate then the compressor, in chain order'] = first?.instanceId === gate && second?.instanceId === compressor && first.stageIndex === 0 && second.stageIndex === 1
  results['playing: the compressor takes gain off a signal over its threshold'] = (second?.gainReductionDb ?? 0) > 0 && synth.seen.maxReduction > 0
  results['playing: the compressor output is quieter than its input by the reduction'] = second !== undefined && second.output.rms.left < second.input.rms.left
  results['playing: the signal moves the input level'] = synth.seen.maxInputRms > 0.001
  results['playing: the gate passes a loud signal without reduction'] = first !== undefined && first.gainReductionDb === 0
  results['playing: the Synth reports sounding voices'] = synth.seen.maxVoices > 0
  synth.stop()

  const drums = watch('drums')
  await until('a pad note-on and a playhead while playing', () => drums.seen.noteOns.has(padNote) && drums.seen.maxPlayheads > 0)
  const playingDrums = { noteOns: [...drums.seen.noteOns], voices: drums.seen.maxVoices, playheads: drums.seen.maxPlayheads, stages: drums.seen.chain?.stages.length }
  results['playing: the Drum Rack pad note-on arrives'] = drums.seen.noteOns.has(padNote)
  results['playing: the Drum Rack reports a voice and its playhead'] = drums.seen.maxVoices > 0 && drums.seen.maxPlayheads > 0
  results['playing: a track with no devices reports no stages'] = drums.seen.chain?.stages.length === 0
  drums.stop()

  // 2. Transport stopped: the paused session stays live and a note played live reaches the same subscriptions.
  await controller.pause(0)
  await controller.ensurePrepared(transport('paused'))
  results['stopped: the transport is not running'] = !controller.isActive()
  const stoppedDrums = watch('drums')
  controller.startLiveNote({ trackId: 'drums', pitch: padNote, velocity: 1 })
  await until('a live pad note-on with the transport stopped', () => stoppedDrums.seen.noteOns.has(padNote))
  results['stopped: a live note flashes the pad'] = stoppedDrums.seen.noteOns.has(padNote) && !controller.isActive()
  stoppedDrums.stop()

  const stoppedSynth = watch('synth')
  const live = controller.startLiveNote({ trackId: 'synth', pitch: 60, velocity: 1 })
  await until('a live synth voice moving the compressor with the transport stopped', () => stoppedSynth.seen.maxVoices > 0 && stoppedSynth.seen.maxReduction > 0 && stoppedSynth.seen.maxInputRms > 0.001)
  const stoppedSynthSeen = { voices: stoppedSynth.seen.maxVoices, maxReduction: stoppedSynth.seen.maxReduction, maxInputRms: stoppedSynth.seen.maxInputRms }
  results['stopped: a live note moves the device levels and the gain reduction'] = stoppedSynth.seen.maxReduction > 0 && stoppedSynth.seen.maxInputRms > 0.001 && !controller.isActive()
  results['stopped: a live note shows a sounding voice'] = stoppedSynth.seen.maxVoices > 0

  if (live) controller.releaseLiveNote(live)
  stoppedSynth.stop()

  // 3. Nobody watching: the core is asked to measure nothing, so no further frame arrives.
  const frames = stoppedSynth.seen.chains
  await new Promise<void>((resolve) => setTimeout(resolve, 300))
  results['unsubscribed: no frame follows the last unsubscription'] = stoppedSynth.seen.chains === frames

  Object.assign(window, { __browserFixtureResults: results, __browserFixtureData: { playingSynth, playingDrums, stoppedSynth: stoppedSynthSeen } })
  await controller.destroy()
}

run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
