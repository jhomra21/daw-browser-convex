// The rig the frozen-track E2Es share: a running AudioContext with a tap that keeps every output sample, the freeze file, the
// seeded tracks, and playScenario, which plays tracks through the real playback compile, hooks and portable controller.
import { createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { AudioEngine } from '@daw-browser/audio-engine/audio-engine'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { Track } from '@daw-browser/timeline-core/types'
import { DEFAULT_TIME_SIGNATURE } from '~/lib/musical-time-format'
import { createPlaybackSnapshotCompiler } from '~/components/timeline/create-playback-snapshot-compiler'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { useTimelinePlayback } from '~/hooks/useTimelinePlayback'
import { createAudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'
import { createLocalExternalProcessorCache } from '~/lib/external-plugins'
import type { AudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'
import type { FrozenStretchPrewarm } from '~/lib/freeze/frozen-stretch-prewarm'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'

export const rate = 48_000
export const renderedBpm = 120

// A 2 s body from 0.5 s on, then a 0.5 s tail, in one 2.5 s file.
export const clipStartSec = 0.5
export const bodySec = 2
export const tailSec = 0.5
export const captureSec = 3.6
export const sound = 1e-3

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// ---- the freeze file: 440 Hz, the left channel twice the right, a linear decay over the tail ----
export const freezeWav = (body = bodySec, tail = tailSec) => {
  const frames = Math.round((body + tail) * rate)
  const bytes = new DataView(new ArrayBuffer(44 + frames * 8))
  const text = (offset: number, value: string) => [...value].forEach((char, index) => bytes.setUint8(offset + index, char.charCodeAt(0)))
  text(0, 'RIFF'); bytes.setUint32(4, 36 + frames * 8, true); text(8, 'WAVE'); text(12, 'fmt ')
  bytes.setUint32(16, 16, true); bytes.setUint16(20, 3, true); bytes.setUint16(22, 2, true); bytes.setUint32(24, rate, true)
  bytes.setUint32(28, rate * 8, true); bytes.setUint16(32, 8, true); bytes.setUint16(34, 32, true); text(36, 'data'); bytes.setUint32(40, frames * 8, true)

  for (let frame = 0; frame < frames; frame += 1) {
    const decay = frame < body * rate ? 1 : 1 - (frame - body * rate) / (tail * rate)
    const value = 0.5 * Math.sin(2 * Math.PI * 440 * frame / rate) * decay
    bytes.setFloat32(44 + frame * 8, value, true)
    bytes.setFloat32(48 + frame * 8, value / 2, true)
  }

  return new File([bytes.buffer], 'freeze.wav', { type: 'audio/wav' })
}

// ---- rig: a running context with a tap that keeps every output sample ----
export type Chunk = { frame: number; left: Float32Array; right: Float32Array }

const tapModule = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.blocks = [] }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0]
    const left = new Float32Array(128), right = new Float32Array(128)
    if (input[0]) left.set(input[0])
    if (input[1]) right.set(input[1]); else if (input[0]) right.set(input[0])
    output.forEach((channel, index) => { if (input[index]) channel.set(input[index]) })
    this.blocks.push({ frame: currentFrame, left, right })
    if (this.blocks.length >= 16) { this.port.postMessage(this.blocks); this.blocks = [] }
    return true
  }
}
registerProcessor('freeze-tap', Tap)`

const createRig = async () => {
  const context = new AudioContext({ latencyHint: 'interactive' })
  const chunks: Chunk[] = []
  await context.resume()
  const url = URL.createObjectURL(new Blob([tapModule], { type: 'text/javascript' }))

  try { await context.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }

  const node = new AudioWorkletNode(context, 'freeze-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })
  node.port.onmessage = (event: MessageEvent<Chunk[]>) => { chunks.push(...event.data) }

  node.connect(context.destination)
  Object.defineProperty(context, 'destination', { value: node })

  return {
    context,
    chunks,
    lend: () => {
      const original = Object.getOwnPropertyDescriptor(window, 'AudioContext')
      Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function lent() { return context } })

      return () => { if (original) Object.defineProperty(window, 'AudioContext', original) }
    },
  }
}

// What came out from a context frame on, per channel.
export const slice = (rig: Awaited<ReturnType<typeof createRig>>, fromFrame: number, frames: number) => {
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)

  for (const chunk of rig.chunks) {
    const offset = chunk.frame - fromFrame

    if (offset < 0 || offset + 128 > frames) continue
    left.set(chunk.left, offset)
    right.set(chunk.right, offset)
  }

  return { left, right }
}

export type Pcm = ReturnType<typeof slice>

export const measure = (pcm: Pcm) => {
  let peak = 0
  let energy = 0
  let first = -1
  let last = -1
  let quiet = 0
  let longestQuiet = 0

  for (let index = 0; index < pcm.left.length; index += 1) {
    const value = Math.max(Math.abs(pcm.left[index]!), Math.abs(pcm.right[index]!))
    peak = Math.max(peak, value)

    if (value > sound) {
      if (first >= 0) longestQuiet = Math.max(longestQuiet, quiet)

      if (first < 0) first = index
      last = index
      quiet = 0
      energy += pcm.left[index]! ** 2 + pcm.right[index]! ** 2
    } else quiet += 1
  }

  const audibleFrames = first < 0 ? 0 : last - first + 1

  return { peak, rms: audibleFrames === 0 ? 0 : Math.sqrt(energy / (2 * audibleFrames)), first, audibleSec: audibleFrames / rate, longestGapSec: longestQuiet / rate }
}

// The residual of one capture against another, each read from its own first sound, in dB relative to the reference energy.
export const nullResidualDb = (pcm: Pcm, reference: Pcm) => {
  const a = measure(pcm)
  const b = measure(reference)

  if (a.first < 0 || b.first < 0) return null
  const frames = Math.min(pcm.left.length - a.first, reference.left.length - b.first)
  let residual = 0
  let energy = 0

  for (let index = 0; index < frames; index += 1) {
    const dl = pcm.left[a.first + index]! - reference.left[b.first + index]!
    const dr = pcm.right[a.first + index]! - reference.right[b.first + index]!
    residual += dl * dl + dr * dr
    energy += reference.left[b.first + index]! ** 2 + reference.right[b.first + index]! ** 2
  }

  return energy === 0 ? null : 10 * Math.log10(Math.max(residual, 1e-30) / energy)
}

// ---- the project ----
export const vst3 = (targetId: string, instanceId: string) => ({
  instanceId, targetId, index: 0,
  manifest: {
    identity: { format: 'vst3' as const, classId: 'fixture-class', vendor: 'Fixture Vendor', name: 'Fixture VST3', version: '1', architecture: 'arm64' as const, binaryFingerprint: 'a'.repeat(64) },
    role: 'effect' as const, audioInputs: [{ name: 'Input', channels: 2, enabled: true }], audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
    sidechainInputs: [], parameters: [], latencyFrames: 0, tailFrames: 0, supportsBypass: true, supportsEditor: false, supportsState: false,
  },
  parameterOverrides: {}, latencyFrames: 0, tailFrames: 0, bypassed: false, health: { state: 'ready' as const, updatedAt: 1 }, updatedAt: 1,
})

export const freezeOf = (trackId: string, assetKey: string, bpm = renderedBpm, body = bodySec, tail = tailSec, clipKey = `${trackId}-clip`): TrackFreeze => ({
  version: 1, id: `freeze-${trackId}`, trackId, renderedBpm: bpm,
  renderedWith: { runtime: 'desktop', timeSignature: { numerator: 4, denominator: 4 }, sampleRate: rate, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } },
  segments: [{ id: 'seg', assetKey, startSec: 0, durationSec: body + tail, sampleRate: rate, channelCount: 2 }],
  windows: [{ id: 'w', segmentId: 'seg', contentOriginFileSec: 0, bodyEndFileSec: body, tailEndFileSec: body + tail }],
  clipWindowIds: { [clipKey]: 'w' },
  lockedInputsFingerprint: 'locked', clipsFingerprintAtFreeze: 'clips', vst3: [], createdAt: 1,
})

export const keysTrack = (id: string, freeze?: TrackFreeze, extra: Partial<Track> = {}, body = bodySec): Track => ({
  id, name: id, kind: 'instrument', volume: 1, freeze, ...extra,
  clips: [{ id: `${id}-clip`, historyRef: `${id}-clip`, name: id, startSec: clipStartSec, duration: body, color: '#888888', midi: { wave: 'sine', notes: [] } }],
})

export const audioTrack = (id: string, assetKey: string, extra: Partial<Track> = {}, clip: Partial<Track['clips'][number]> = {}): Track => ({
  id, name: id, kind: 'audio', volume: 1, ...extra,
  clips: [{
    id: `${id}-clip`, name: id, startSec: clipStartSec, duration: bodySec + tailSec, color: '#888888', sourceAssetKey: assetKey,
    sourceDurationSec: bodySec + tailSec, sourceSampleRate: rate, sourceChannelCount: 2, ...clip,
  }],
})

// ---- the real compile, hooks and controller ----
export type Run = { pcm: Pcm; faults: string[]; renders: number; compiledBpms: number[]; stretchClips: number; warpedResolutions: number; startMs: number; startedAt: number; sessionTrackNames: string[] }

export const playScenario = async (input: { projectId: string; tracks: () => Track[]; bpm: () => number; changeBpmAfterSec?: { after: number; to: (value: number) => void }; captureSec?: number; disposeBeforePlay?: boolean; prewarm?: FrozenStretchPrewarm; resolver?: AudioPcmSourceResolver }): Promise<Run> => {
  const rig = await createRig()
  const restore = rig.lend()
  const engine = new AudioEngine()
  const faults: string[] = []
  const compiledBpms: number[] = []
  let stretchClips = 0
  let warpedResolutions = 0
  let sessionTrackNames: string[] = []
  let renders = 0
  const { prewarm } = input
  // The app keeps one resolver for the project, so the pre-warm's source checks serve the session too.
  const baseResolver = input.resolver ?? createAudioPcmSourceResolver({ projectId: () => input.projectId })

  const resolveAudioSource: typeof baseResolver = Object.assign(async (...args: Parameters<typeof baseResolver>) => {
    if (args[0].audioWarp?.enabled === true) warpedResolutions += 1

    return await baseResolver(...args)
  }, { clear: baseResolver.clear })

  const [volume] = createSignal(1)
  let revision = 0

  const compile = createPlaybackSnapshotCompiler({
    projectId: () => input.projectId, userId: () => '', fullView: { data: undefined }, renderTracks: input.tracks, bpm: input.bpm, timeSignature: () => DEFAULT_TIME_SIGNATURE,
    sidechainRoutes: () => [], masterVolume: { volume }, effectsExportSnapshot: () => undefined, processorEdits: { sequence: () => 0 },
    localExternalProcessors: createLocalExternalProcessorCache(), browserSession: true, playbackRevision: () => ++revision, heldValues: () => new Map(),
    frozenStretch: input.prewarm,
  })

  const host = document.createElement('div')
  document.body.append(host)
  let playback: ReturnType<typeof useTimelinePlayback> | undefined

  const dispose = render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <MidiAccessProvider>
          {(() => {
            playback = useTimelinePlayback(engine, { bpm: input.bpm, getTracks: input.tracks }, undefined, {
              reportFault: (message) => faults.push(message),
              resolveAudioSource,
              createPreparedStretchRepository: prewarm && (() => {
                const repository = prewarm.createRepository()

                return { ...repository, begin: (artifact: Parameters<typeof repository.begin>[0]) => {
                  renders += 1

                  return repository.begin(artifact)
                } }
              }),
              compileSnapshot: async (transport, context) => {
                const result = await compile(transport, context, () => [])

                if (result.supported) {
                  compiledBpms.push(result.snapshot.bpm)
                  sessionTrackNames = result.snapshot.tracks.map((track) => track.name).sort()
                  stretchClips = Math.max(stretchClips, result.snapshot.tracks.flatMap((track) => track.clips).filter((clip) => clip.audioWarp?.enabled === true).length)
                }

                return result
              },
            })

            return null
          })()}
        </MidiAccessProvider>
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), host)

  if (!playback) throw new Error('The hooks did not mount.')
  const mounted = playback
  flush()

  try {
    await rig.context.resume()
    await sleep(300)
    let fromFrame = Math.round(rig.context.currentTime * rate)

    // What a stop, a playhead move or a paused-preview rebuild does to the prepared backends before the next play.
    if (input.disposeBeforePlay) await mounted.disposePreparedBackends()

    const started = performance.now()
    await mounted.handlePlay(input.tracks())
    const startedAt = performance.now()
    const startMs = startedAt - started

    // A play that waited for preparation starts sounding when it is done, so the capture window opens then.
    if (startMs > 1_000) fromFrame = Math.round(rig.context.currentTime * rate) - Math.round(0.2 * rate)

    if (input.changeBpmAfterSec) {
      await sleep(input.changeBpmAfterSec.after * 1000)
      input.changeBpmAfterSec.to(132)
      flush()
    }

    const capture = input.captureSec ?? captureSec
    const deadline = performance.now() + 20_000

    while (rig.context.currentTime * rate < fromFrame + (capture + 0.3) * rate && performance.now() < deadline) await sleep(50)
    await sleep(200)
    const pcm = slice(rig, fromFrame, Math.round(capture * rate))

    return { pcm, faults, renders, compiledBpms, stretchClips, warpedResolutions, startMs, startedAt, sessionTrackNames }
  } finally {
    mounted.handleStop()
    await mounted.disposePreparedBackends()
    dispose()
    host.remove()
    restore()
    await rig.context.close()
  }
}

