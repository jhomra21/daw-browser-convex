// Page side of the frozen-track playback E2E (driver: track-freeze-playback.browser.test.ts).
//
// How frozen playback could fail, and the scenario that catches each. Every scenario runs the real playback compile, the real
// useTimelinePlayback, the real portable controller, the WASM core and a real AudioContext in Chromium; the output is captured
// sample by sample from a worklet tap on the context destination.
//
// Playback
// - a frozen track is silent, or plays through its devices again               -> rendered tempo: peak and RMS match the unfrozen reference of the same file
// - the freeze file is read from the wrong offset                               -> null residual against the reference is below -60 dB
// - the tail is missing or cut                                                  -> the audible span at the rendered tempo is body plus tail
// - mixer edits are ignored by a frozen track                                   -> volume 0.5 halves the peak
// - a missing freeze asset crashes playback or plays something else             -> peak 0, no fault
// Tempo
// - the rendered tempo still prepares stretch assets                            -> zero stretch clips and zero warped source resolutions
// - another tempo prepares more or fewer than one stretch per derived clip      -> prepared stretch clips equal the derived clips
// - a faster or slower project tempo plays the file at the rendered speed       -> the audible span scales with the tempo ratio
// - a tempo change while playing stops or glitches the session                  -> output keeps sounding across the change, no fault, compile saw both tempos
// Browser VST3 rules
// - a frozen VST3 track is still left out of a browser session                  -> compile membership
// - a track routed into a frozen VST3 track is still silenced                   -> compile membership
// - an unfrozen VST3 track, or what routes into it, starts playing              -> still left out
// - the desktop compile still hosts the frozen track's VST3                     -> a project with only a frozen VST3 track needs no native playback
// Export
// - a project whose only VST3 track is frozen refuses to export in the browser   -> prepareTimelineExport resolves with audio clips and no device rows
// Header, lanes and device panel (the real Timeline over a seeded local project)
// - a frozen VST3 track still says "Desktop only"                                -> its header says "Frozen at N BPM" and is not dimmed
// - a track routed into a frozen VST3 track is dimmed or labelled                -> it is neither
// - the tempo it was frozen at, or the quality warning, is not shown             -> "Frozen at 80 BPM" with the 0.75x to 1.33x warning at 120 BPM
// - a missing freeze file looks like any frozen track                            -> "Frozen audio missing"
// - a frozen lane and its tail look like any other lane                          -> lane, clip and tail markers, none on an unfrozen lane
// - devices of a frozen track look editable                                      -> the device lock is on the panel of a frozen track only
import '~/index.css'
import { createSignal, flush } from 'solid-js'
import { render } from '@solidjs/web'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/solid-router'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { AudioEngine } from '@daw-browser/audio-engine/audio-engine'
import { createLocalAssetId } from '@daw-browser/shared'
import type { TrackFreeze } from '@daw-browser/timeline-core/track-freeze'
import type { Track } from '@daw-browser/timeline-core/types'
import Timeline from '~/components/Timeline'
import { createPlaybackSnapshotCompiler } from '~/components/timeline/create-playback-snapshot-compiler'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { useTimelinePlayback } from '~/hooks/useTimelinePlayback'
import { createAudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'
import { createExportQueue } from '~/lib/export/export-queue'
import { createTimelineExportService } from '~/lib/export/timeline-export-service'
import { createLocalExternalProcessorCache, setLocalExternalProcessor } from '~/lib/external-plugins'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject, openLocalProjectDb } from '~/lib/local-project-db'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { setLocalTrackFreeze } from '~/lib/freeze/local-track-freeze-store'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'

const rate = 48_000
const renderedBpm = 120
// A 2 s body from 0.5 s on, then a 0.5 s tail, in one 2.5 s file.
const clipStartSec = 0.5
const bodySec = 2
const tailSec = 0.5
const captureSec = 3.6
const sound = 1e-3

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// ---- the freeze file: 440 Hz, the left channel twice the right, a linear decay over the tail ----
const freezeWav = (body = bodySec, tail = tailSec) => {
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
type Chunk = { frame: number; left: Float32Array; right: Float32Array }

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
const slice = (rig: Awaited<ReturnType<typeof createRig>>, fromFrame: number, frames: number) => {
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

type Pcm = ReturnType<typeof slice>

const measure = (pcm: Pcm) => {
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
const nullResidualDb = (pcm: Pcm, reference: Pcm) => {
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
const vst3 = (targetId: string, instanceId: string) => ({
  instanceId, targetId, index: 0,
  manifest: {
    identity: { format: 'vst3' as const, classId: 'fixture-class', vendor: 'Fixture Vendor', name: 'Fixture VST3', version: '1', architecture: 'arm64' as const, binaryFingerprint: 'a'.repeat(64) },
    role: 'effect' as const, audioInputs: [{ name: 'Input', channels: 2, enabled: true }], audioOutputs: [{ name: 'Output', channels: 2, enabled: true }],
    sidechainInputs: [], parameters: [], latencyFrames: 0, tailFrames: 0, supportsBypass: true, supportsEditor: false, supportsState: false,
  },
  parameterOverrides: {}, latencyFrames: 0, tailFrames: 0, bypassed: false, health: { state: 'ready' as const, updatedAt: 1 }, updatedAt: 1,
})

const freezeOf = (trackId: string, assetKey: string, bpm = renderedBpm, body = bodySec, tail = tailSec, clipKey = `${trackId}-clip`): TrackFreeze => ({
  version: 1, id: `freeze-${trackId}`, trackId, renderedBpm: bpm,
  renderedWith: { runtime: 'desktop', timeSignature: { numerator: 4, denominator: 4 }, sampleRate: rate, tail: { thresholdDbfs: -60, holdSec: 1, maximumSec: 10 } },
  segments: [{ id: 'seg', assetKey, startSec: 0, durationSec: body + tail, sampleRate: rate, channelCount: 2 }],
  windows: [{ id: 'w', segmentId: 'seg', contentOriginFileSec: 0, bodyEndFileSec: body, tailEndFileSec: body + tail }],
  clipWindowIds: { [clipKey]: 'w' },
  lockedInputsFingerprint: 'locked', clipsFingerprintAtFreeze: 'clips', vst3: [], createdAt: 1,
})

const keysTrack = (id: string, freeze?: TrackFreeze, extra: Partial<Track> = {}, body = bodySec): Track => ({
  id, name: id, kind: 'instrument', volume: 1, freeze, ...extra,
  clips: [{ id: `${id}-clip`, historyRef: `${id}-clip`, name: id, startSec: clipStartSec, duration: body, color: '#888888', midi: { wave: 'sine', notes: [] } }],
})

const audioTrack = (id: string, assetKey: string, extra: Partial<Track> = {}, clip: Partial<Track['clips'][number]> = {}): Track => ({
  id, name: id, kind: 'audio', volume: 1, ...extra,
  clips: [{
    id: `${id}-clip`, name: id, startSec: clipStartSec, duration: bodySec + tailSec, color: '#888888', sourceAssetKey: assetKey,
    sourceDurationSec: bodySec + tailSec, sourceSampleRate: rate, sourceChannelCount: 2, ...clip,
  }],
})

// ---- the real compile, hooks and controller ----
type Run = { pcm: Pcm; faults: string[]; compiledBpms: number[]; stretchClips: number; warpedResolutions: number; startMs: number; sessionTrackNames: string[] }

const playScenario = async (input: { projectId: string; tracks: () => Track[]; bpm: () => number; changeBpmAfterSec?: { after: number; to: (value: number) => void }; captureSec?: number }): Promise<Run> => {
  const rig = await createRig()
  const restore = rig.lend()
  const engine = new AudioEngine()
  const faults: string[] = []
  const compiledBpms: number[] = []
  let stretchClips = 0
  let warpedResolutions = 0
  let sessionTrackNames: string[] = []
  const baseResolver = createAudioPcmSourceResolver({ projectId: () => input.projectId })

  const resolveAudioSource: typeof baseResolver = Object.assign(async (...args: Parameters<typeof baseResolver>) => {
    if (args[0].audioWarp?.enabled === true) warpedResolutions += 1

    return await baseResolver(...args)
  }, { clear: baseResolver.clear })

  const [volume] = createSignal(1)
  let revision = 0

  const compile = createPlaybackSnapshotCompiler({
    projectId: () => input.projectId, userId: () => '', fullView: { data: undefined }, renderTracks: input.tracks, bpm: input.bpm,
    sidechainRoutes: () => [], masterVolume: { volume }, effectsExportSnapshot: () => undefined, processorEdits: { sequence: () => 0 },
    localExternalProcessors: createLocalExternalProcessorCache(), browserSession: true, playbackRevision: () => ++revision, heldValues: () => new Map(),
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
    const fromFrame = Math.round(rig.context.currentTime * rate)
    const started = performance.now()
    await mounted.handlePlay(input.tracks())
    const startMs = performance.now() - started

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

    return { pcm, faults, compiledBpms, stretchClips, warpedResolutions, startMs, sessionTrackNames }
  } finally {
    mounted.handleStop()
    await mounted.disposePreparedBackends()
    dispose()
    host.remove()
    restore()
    await rig.context.close()
  }
}

const dbOrNull = (value: number | null) => value === null ? null : Math.round(value * 10) / 10

const membershipOf = async (projectId: string, browserSession: boolean, tracks: Track[]) => {
  const [volume] = createSignal(1)

  const compile = createPlaybackSnapshotCompiler({
    projectId: () => projectId, userId: () => '', fullView: { data: undefined }, renderTracks: () => tracks, bpm: () => renderedBpm,
    sidechainRoutes: () => [], masterVolume: { volume }, effectsExportSnapshot: () => undefined, processorEdits: { sequence: () => 0 },
    localExternalProcessors: createLocalExternalProcessorCache(), browserSession, playbackRevision: () => 1, heldValues: () => new Map(),
  })

  const result = await compile({ state: 'stopped', playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 }, undefined, () => [])

  if (!result.supported) throw new Error(result.reasons.join('; '))

  return {
    names: result.snapshot.tracks.map((track) => track.name).sort(),
    attachments: result.snapshot.nativeExternalAttachmentPlan?.attachments.map((attachment) => attachment.instanceId) ?? [],
    requiresNativePlayback: result.snapshot.requiresNativePlayback === true,
  }
}

// ---- the real Timeline: headers, lanes and the device panel of a seeded local project ----
const headers = () => Object.fromEntries([...document.querySelectorAll('[data-track-name]')].map((name) => {
  const notice = name.parentElement?.querySelector('[role="status"][title]')
  const row = name.closest('.track-row-divider')

  return [name.textContent ?? '', {
    label: notice?.textContent ?? '',
    title: notice?.getAttribute('title') ?? '',
    dimmed: row instanceof HTMLElement && getComputedStyle(row).opacity !== '1',
  }]
}))

const until = async (condition: () => boolean, what: string) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) await sleep(50)

  if (!condition()) throw new Error(`${what} did not settle.`)
}

const headerPhase = async (results: Record<string, boolean>, data: Record<string, unknown>) => {
  const project = await createLocalProject('Frozen headers')
  const repository = createLocalTimelineRepository(project.id)
  const file = (sourceKind: 'freeze') => createLocalAsset({ projectId: project.id, file: freezeWav(), metadata: { sourceKind, durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
  const midi = { wave: 'sine' as const, notes: [] }

  // The plug-in goes in first: a frozen track refuses new devices.
  const frozenTrack = async (name: string, bpm: number, assetKey: string, withVst3 = false) => {
    const track = await repository.createTrack({ name, kind: 'instrument' })
    const clip = await repository.createClip({ trackId: track.id, startSec: clipStartSec, duration: bodySec, name, midi })

    if (withVst3) await setLocalExternalProcessor(project.id, vst3(track.id, crypto.randomUUID()))
    await setLocalTrackFreeze(project.id, freezeOf(track.id, assetKey, bpm, bodySec, tailSec, clip.historyRef))

    return track
  }

  const keys = await frozenTrack('Keys', renderedBpm, (await file('freeze')).id, true)
  const lostAsset = await file('freeze')
  const lost = await frozenTrack('Lost', renderedBpm, lostAsset.id)
  const slow = await frozenTrack('Slow', 80, (await file('freeze')).id)
  const plain = await repository.createTrack({ name: 'Plain', kind: 'audio' })
  await repository.createTrack({ name: 'Child', kind: 'audio', groupId: undefined, outputTargetId: keys.id })
  await (await openLocalProjectDb(project.id)).delete('assets', lostAsset.id)
  await setLocalExternalProcessor(project.id, vst3(plain.id, crypto.randomUUID()))

  history.replaceState(null, '', `?timeline&projectId=${project.id}`)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['session'], null)

  const route = createRootRoute({
    component: () => <QueryClientProvider client={client}>
      <ColorModeProvider>
        <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
          <MidiAccessProvider>
            <Timeline bootstrapIfEmpty={false} dashboardEnabled={false} dashboardView={() => null} setDashboardParam={() => {}} />
          </MidiAccessProvider>
        </AppPreferencesProvider>
      </ColorModeProvider>
    </QueryClientProvider>,
  })

  render(() => <RouterProvider router={createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ['/'] }) })} />, document.body)
  await until(() => 'Child' in headers(), 'The track headers')
  // The notices read the project's files asynchronously; give them time to land before reading the headers.
  await sleep(2_000)
  const shown = headers()
  const lane = (trackId: string) => document.querySelector(`[data-timeline-track-lane="${trackId}"]`)

  const selectTrack = async (name: string) => {
    ;(document.querySelector(`[data-track-name="${name}"]`)?.closest('button') ?? document.querySelector(`[data-track-name="${name}"]`))?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await sleep(300)
  }

  const panelLock = async (name: string) => {
    await selectTrack(name)

    return document.querySelector('[data-frozen-device-lock]') !== null
  }

  const panelOpen = [...document.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Show')
  panelOpen?.click()
  await sleep(500)
  const lockedOnFrozen = await panelLock('Keys')
  const lockedOnPlain = await panelLock('Plain')

  results['a-frozen-vst3-track-header-says-frozen-at-bpm-and-is-not-dimmed'] = shown.Keys?.label === 'Frozen at 120 BPM' && !shown.Keys.dimmed
  results['an-unfrozen-vst3-track-header-still-says-desktop-only'] = shown.Plain?.label === 'Desktop only' && !!shown.Plain.dimmed
  results['a-track-routed-into-a-frozen-vst3-track-is-neither-labelled-nor-dimmed'] = shown.Child?.label === '' && !shown.Child.dimmed
  results['a-missing-freeze-file-says-frozen-audio-missing'] = shown.Lost?.label === 'Frozen audio missing'
  results['a-freeze-outside-the-quality-range-warns'] = shown.Slow?.label === 'Frozen at 80 BPM' && shown.Slow.title.includes('0.75x to 1.33x')
  results['a-frozen-lane-clip-and-tail-are-marked'] = lane(keys.id)?.hasAttribute('data-frozen-lane') === true
    && lane(keys.id)?.querySelectorAll('[data-frozen-clip]').length === 1 && lane(keys.id)?.querySelectorAll('[data-frozen-tail]').length === 1
  results['an-unfrozen-lane-is-not-marked'] = lane(plain.id)?.hasAttribute('data-frozen-lane') === false && lane(plain.id)?.querySelector('[data-frozen-clip],[data-frozen-tail]') === null
  results['the-device-panel-is-locked-for-a-frozen-track-only'] = lockedOnFrozen && !lockedOnPlain
  data.headers = shown
  data.panel = { lockedOnFrozen, lockedOnPlain, openedByShowButton: panelOpen !== undefined }
}

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, unknown> = {}

  try {
    const project = await createLocalProject('Track freeze playback')
    const projectId = project.id
    const freezeAsset = await createLocalAsset({ projectId, file: freezeWav(), metadata: { sourceKind: 'freeze', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
    const plainAsset = await createLocalAsset({ projectId, file: freezeWav(), metadata: { sourceKind: 'upload', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
    await setLocalExternalProcessor(projectId, vst3('keys', crypto.randomUUID()))
    const [bpm, setBpm] = createSignal(renderedBpm)

    const frozen = () => [keysTrack('keys', freezeOf('keys', freezeAsset.id))]
    const reference = () => [audioTrack('ref', plainAsset.id)]

    const atRendered = await playScenario({ projectId, tracks: frozen, bpm })
    const referenceRun = await playScenario({ projectId, tracks: reference, bpm })
    const renderedMeasure = measure(atRendered.pcm)
    const referenceMeasure = measure(referenceRun.pcm)
    const halfVolume = await playScenario({ projectId, tracks: () => [keysTrack('keys', freezeOf('keys', freezeAsset.id), { volume: 0.5 })], bpm })
    const missing = await playScenario({ projectId, tracks: () => [keysTrack('keys', freezeOf('keys', createLocalAssetId()))], bpm })

    // Tempo: 0.9x and 1.1x of the rendered tempo, each against the same file warped as one stretch clip.
    const tempoRuns = [] as { ratio: number; frozen: Run; reference: Run }[]

    for (const ratio of [0.9, 1.1]) {
      setBpm(Math.round(renderedBpm * ratio))
      flush()

      tempoRuns.push({
        ratio,
        frozen: await playScenario({ projectId, tracks: frozen, bpm }),
        reference: await playScenario({
          projectId,
          tracks: () => [audioTrack('ref', plainAsset.id, {}, { audioWarp: { enabled: true, mode: 'stretch', sourceBpm: renderedBpm }, duration: (bodySec + tailSec) / ratio })],
          bpm,
        }),
      })
    }

    setBpm(renderedBpm)
    flush()
    const duringPlayback = await playScenario({ projectId, tracks: frozen, bpm, changeBpmAfterSec: { after: 1, to: setBpm } })

    results['the-rendered-tempo-plays-the-frozen-file'] = atRendered.faults.length === 0 && renderedMeasure.peak > 0.45 && Math.abs(renderedMeasure.peak - referenceMeasure.peak) < 0.01
    results['the-rendered-tempo-null-residual-is-below-minus-60-db'] = (nullResidualDb(atRendered.pcm, referenceRun.pcm) ?? 0) < -60
    results['the-audible-span-is-body-plus-tail'] = Math.abs(renderedMeasure.audibleSec - (bodySec + tailSec)) < 0.06
    results['the-rendered-tempo-prepares-no-stretch'] = atRendered.stretchClips === 0 && atRendered.warpedResolutions === 0
    results['a-mixer-edit-reaches-a-frozen-track'] = Math.abs(measure(halfVolume.pcm).peak - renderedMeasure.peak / 2) < 0.01
    results['a-missing-freeze-asset-is-silent-without-a-fault'] = measure(missing.pcm).peak === 0 && missing.faults.length === 0
    results['the-frozen-track-is-in-the-browser-session'] = atRendered.sessionTrackNames.join() === 'keys'

    for (const { ratio, frozen: frozenRun, reference: warpedRun } of tempoRuns) {
      const key = String(ratio).replace('.', '-')
      const expectedSpan = ratio < 1 ? bodySec : (bodySec + tailSec) / ratio
      results[`${key}x-faults-none`] = frozenRun.faults.length === 0
      results[`${key}x-prepares-one-stretch-per-derived-clip`] = frozenRun.stretchClips === (ratio < 1 ? 1 : 2) && frozenRun.warpedResolutions >= frozenRun.stretchClips
      results[`${key}x-audible-span-follows-the-tempo-ratio`] = Math.abs(measure(frozenRun.pcm).audibleSec - expectedSpan) < 0.08
      // A stretched pure tone shifts in phase from one stretch to the next, so the sample null of two stretches says little; the level is what must agree.
      results[`${key}x-level-matches-the-warped-file`] = Math.abs(measure(frozenRun.pcm).rms / measure(warpedRun.pcm).rms - 1) < 0.1
    }

    // Prepare cost: starting a 60 s frozen track at another tempo, against starting it at the rendered tempo.
    const longBody = 55
    const longAsset = await createLocalAsset({ projectId, file: freezeWav(longBody, 5), metadata: { sourceKind: 'freeze', durationSec: 60, sampleRate: rate, channelCount: 2 } })
    const longTracks = () => [keysTrack('keys', freezeOf('keys', longAsset.id, renderedBpm, longBody, 5), {}, longBody)]
    setBpm(renderedBpm)
    flush()
    const longAtRendered = await playScenario({ projectId, tracks: longTracks, bpm, captureSec: 0.5 })
    const longPrepare = [] as { ratio: number; startMs: number; prepareMsPerAudioMinute: number; preparedStretchClips: number; faults: string[] }[]

    for (const ratio of [0.9, 1.1]) {
      setBpm(Math.round(renderedBpm * ratio))
      flush()
      const longRun = await playScenario({ projectId, tracks: longTracks, bpm, captureSec: 0.5 })
      longPrepare.push({ ratio, startMs: Math.round(longRun.startMs), prepareMsPerAudioMinute: Math.round(longRun.startMs - longAtRendered.startMs), preparedStretchClips: longRun.stretchClips, faults: longRun.faults })
    }

    setBpm(renderedBpm)
    flush()
    const changed = measure(duringPlayback.pcm)
    results['a-long-frozen-track-starts-at-another-tempo-without-a-fault'] = longPrepare.every((entry) => entry.faults.length === 0 && entry.preparedStretchClips === (entry.ratio < 1 ? 1 : 2))
    results['a-tempo-change-during-playback-adopts-without-a-fault'] = duringPlayback.faults.length === 0 && duringPlayback.compiledBpms.includes(132) && changed.peak > 0.2 && changed.longestGapSec < 0.01

    // Browser VST3 rules: membership of the browser and desktop compiles.
    await setLocalExternalProcessor(projectId, vst3('plain', crypto.randomUUID()))

    const membership = [
      keysTrack('keys', freezeOf('keys', freezeAsset.id)),
      audioTrack('plain', plainAsset.id),
      audioTrack('into-keys', plainAsset.id, { outputTargetId: 'keys' }),
      audioTrack('into-plain', plainAsset.id, { outputTargetId: 'plain' }),
    ]

    const browserNames = await membershipOf(projectId, true, membership)
    const desktopNames = await membershipOf(projectId, false, membership)

    results['a-frozen-vst3-track-is-in-the-browser-compile'] = browserNames.names.includes('keys')
    results['a-track-routed-into-a-frozen-vst3-track-is-not-silenced'] = browserNames.names.includes('into-keys')
    results['an-unfrozen-vst3-track-and-what-routes-into-it-stay-out'] = !browserNames.names.includes('plain') && !browserNames.names.includes('into-plain')
    results['the-desktop-compile-keeps-every-track'] = desktopNames.names.length === 4

    // Export: the only VST3 track is frozen.
    const onlyFrozen = await createLocalProject('Frozen only export')
    const exportAsset = await createLocalAsset({ projectId: onlyFrozen.id, file: freezeWav(), metadata: { sourceKind: 'freeze', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
    await setLocalExternalProcessor(onlyFrozen.id, vst3('keys', crypto.randomUUID()))
    // The desktop attachment plan cannot be built in a page without the native host, so the evidence is whether the session still needs it.
    const desktopFrozenOnly = await membershipOf(onlyFrozen.id, false, [keysTrack('keys', freezeOf('keys', exportAsset.id))])
    const desktopUnfrozenOnly = await membershipOf(onlyFrozen.id, false, [keysTrack('keys')])
    const queue = createExportQueue()

    const service = createTimelineExportService({
      queue, getProjectGeneration: () => 1, getTracks: () => [keysTrack('keys', freezeOf('keys', exportAsset.id))], getBpm: () => renderedBpm,
      getMasterVolume: () => 1, getProjectId: () => onlyFrozen.id, getUserId: () => undefined, getCloudRenderRows: () => undefined,
      getAutomationPatches: () => [], getEffectsExportSnapshot: () => undefined, getSidechainRoutes: () => [], loadCapturedClipBuffer: async () => ({ status: 'missing' }),
    })

    const prepared = await service.prepareTimelineExport({
      range: { mode: 'whole' }, formats: ['wav'],
      render: { sampleRate: rate, numberOfChannels: 2, normalization: { mode: 'none' }, tail: { mode: 'none' } },
      encoding: { bitrateByFormat: {}, wav: { codec: 'pcm-s16', dither: 'none' } },
    }).then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error: String(error) }))

    results['an-unfrozen-vst3-track-needs-native-playback-on-desktop'] = desktopUnfrozenOnly.requiresNativePlayback
    results['a-frozen-vst3-track-needs-no-native-playback-on-desktop'] = !desktopFrozenOnly.requiresNativePlayback && desktopFrozenOnly.names.join() === 'keys'
    results['a-project-whose-only-vst3-track-is-frozen-prepares-an-export'] = prepared.ok
      && prepared.value.snapshot.tracks[0]?.kind === 'audio'
      && prepared.value.snapshot.tracks[0].clips.length > 0
      && prepared.value.snapshot.tracks[0].clips.every((clip) => clip.sourceAssetKey === exportAsset.id)
    queue.dispose()

    data.recordedAt = new Date().toISOString()
    data.sampleRate = rate
    data.renderedBpm = renderedBpm
    data.perTrack = {
      frozen: { ...renderedMeasure, nullResidualDbVsReference: dbOrNull(nullResidualDb(atRendered.pcm, referenceRun.pcm)), preparedStretchClips: atRendered.stretchClips, warpedResolutions: atRendered.warpedResolutions, startMs: Math.round(atRendered.startMs) },
      reference: { ...referenceMeasure, startMs: Math.round(referenceRun.startMs) },
      frozenAtHalfVolume: measure(halfVolume.pcm),
      missingAsset: { ...measure(missing.pcm), faults: missing.faults },
      duringTempoChange: { ...changed, compiledBpms: duringPlayback.compiledBpms, faults: duringPlayback.faults },
    }
    // The short runs' start time over the rendered tempo, scaled to a minute: dominated by fixed set-up cost, see prepareCost for the slope.
    data.tempo = tempoRuns.map(({ ratio, frozen: frozenRun, reference: warpedRun }) => ({
      ratio, bpm: Math.round(renderedBpm * ratio), preparedStretchClips: frozenRun.stretchClips, warpedResolutions: frozenRun.warpedResolutions,
      audibleSec: measure(frozenRun.pcm).audibleSec, nullResidualDbVsWarpedFile: dbOrNull(nullResidualDb(frozenRun.pcm, warpedRun.pcm)),
      startMs: Math.round(frozenRun.startMs), prepareMsPerAudioMinute: Math.round((frozenRun.startMs - atRendered.startMs) / ((bodySec + tailSec) / 60)),
    }))
    data.prepareCost = { audioSec: 60, startMsAtRenderedTempo: Math.round(longAtRendered.startMs), atOtherTempos: longPrepare }
    data.membership = { browser: browserNames, desktop: desktopNames, desktopFrozenOnly, desktopUnfrozenOnly }

    if (!prepared.ok) data.exportError = prepared.error
    await headerPhase(results, data)
    Object.defineProperty(window, '__browserFixtureData', { value: data, configurable: true })
    Object.defineProperty(window, '__browserFixtureResults', { value: results, configurable: true })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
