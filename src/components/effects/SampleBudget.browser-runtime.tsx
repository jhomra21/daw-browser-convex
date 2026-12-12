import { FX_DEVICE_HEIGHT_PX } from '~/lib/timeline-utils'
// Page side of the sample-budget E2E (driver: SampleBudget.browser.test.ts). The real sampled instrument session (one aggregate budget
// shared by the Sampler and Drum Rack syncs), the real Sampler and Drum Rack panes, and the real live-note hooks over the portable
// controller, WASM core and an AudioContext with a tap on its destination. The stand-ins are the decoder (it generates tone pages of the
// declared length instead of reading a file) and the project snapshot (track A's instrument).
import '~/index.css'
import { createComponent, createSignal, flush, untrack } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'

import { AudioEngine, type EngineDisposition } from '@daw-browser/audio-engine/audio-engine'
import {
  assignSampleToDrumRackPad, createDefaultDrumRackParams, createDefaultSamplerParams,
  type DecodedAudioPage, type DrumRackPadSample, type SamplerZone, type TrackInstrumentParams,
} from '@daw-browser/shared'
import DrumRack from '~/components/effects/DrumRack'
import Sampler from '~/components/effects/Sampler'
import { DeviceCollapseProvider } from '~/components/timeline/create-effects-panel-device-collapse'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { MidiAccessProvider } from '~/context/midi-access'
import { createEffectsPanelController, type EffectsPanelExportSnapshot } from '~/components/timeline/create-effects-panel-controller'
import { createExportRenderStateSnapshot } from '~/lib/export/export-render-state'
import { compileLivePlaybackSnapshot, type LivePlaybackSnapshotCompilation, type LivePlaybackTransport } from '~/lib/live-playback-snapshot'
import { setLocalEffect } from '~/lib/local-effects'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { createSampledInstrumentSession } from '~/lib/sampled-instrument-session'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'
import { createFlushedRoot, mountElement } from '~/test-support/create-flushed-root'
import { settle } from '~/test-support/modulation-panel-fixture'
import { useTimelinePlayback } from '~/hooks/useTimelinePlayback'
import { useTimelineMidiOverlay } from '~/hooks/useTimelineMidiOverlay'
import { useTimelineSelectionState } from '~/hooks/useTimelineSelectionState'

const rate = 48_000
const mebibyte = 1024 * 1024
const auditionSec = 0.6
const soundThreshold = 1e-4
const projectId = `project:${crypto.randomUUID()}`

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// ---- rig: a running context with a tap on its destination ----
type Block = { frame: number; peak: number }

const tapModule = `
class Tap extends AudioWorkletProcessor {
  constructor() { super(); this.frames = []; this.peaks = [] }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0]
    let peak = 0
    for (let channel = 0; channel < input.length; channel++) {
      const samples = input[channel]
      for (let index = 0; index < samples.length; index++) peak = Math.max(peak, Math.abs(samples[index]))
      if (output[channel]) output[channel].set(samples)
    }
    this.frames.push(currentFrame); this.peaks.push(peak)
    if (peak > 0 || this.frames.length >= 8) { this.port.postMessage({ frames: this.frames, peaks: this.peaks }); this.frames = []; this.peaks = [] }
    return true
  }
}
registerProcessor('sample-budget-tap', Tap)`

const createRig = async () => {
  const context = new AudioContext({ latencyHint: 'interactive' })
  const blocks: Block[] = []
  const waiters: { frame: number; resolve: () => void }[] = []
  await context.resume()
  const url = URL.createObjectURL(new Blob([tapModule], { type: 'text/javascript' }))

  try { await context.audioWorklet.addModule(url) } finally { URL.revokeObjectURL(url) }

  const node = new AudioWorkletNode(context, 'sample-budget-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] })

  node.port.onmessage = (event: MessageEvent<{ frames: number[]; peaks: number[] }>) => {
    event.data.frames.forEach((frame, index) => blocks.push({ frame, peak: event.data.peaks[index] ?? 0 }))
    const last = event.data.frames[event.data.frames.length - 1] ?? 0

    for (const waiter of waiters.splice(0)) {
      if (last >= waiter.frame) waiter.resolve()
      else waiters.push(waiter)
    }
  }

  node.connect(context.destination)
  // Every session the product creates connects to context.destination: it now reaches the tap first.
  Object.defineProperty(context, 'destination', { value: node })

  return {
    context,
    blocks,
    untilFrame: (frame: number) => new Promise<void>((resolve) => { waiters.push({ frame, resolve }) }),
    // The engine builds its context when the first audio is needed: that construction hands it this one.
    lend: () => {
      const original = Object.getOwnPropertyDescriptor(window, 'AudioContext')
      Object.defineProperty(window, 'AudioContext', { configurable: true, writable: true, value: function lent() { return context } })

      return () => { if (original) Object.defineProperty(window, 'AudioContext', original) }
    },
  }
}

type Rig = Awaited<ReturnType<typeof createRig>>

// ---- the project: samples are declared by length and decoded as tone pages ----
const sampleRef = (assetKey: string, name: string, seconds: number): DrumRackPadSample => ({
  assetKey, name, url: `blob:sample-budget/${assetKey}`, sourceKind: 'upload', source: { durationSec: seconds, sampleRate: rate, channelCount: 2 },
})

const zone = (id: string, sample: DrumRackPadSample): SamplerZone => ({
  id, sample, keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127, rootNote: 60, tuneCents: 0, gain: 1, pan: 0,
  roundRobinGroup: 0, roundRobinIndex: 0, playbackMode: 'forward-loop', startSec: 0, endSec: sample.source.durationSec, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'gate',
})

const pageFrames = 65_536

const decodePages = async function* (_source: Blob | string | URL | Request, options?: { startFrame?: number; endFrame?: number }): AsyncGenerator<DecodedAudioPage> {
  const endFrame = options?.endFrame ?? 0

  for (let startFrame = options?.startFrame ?? 0; startFrame < endFrame; startFrame += pageFrames) {
    const frameCount = Math.min(pageFrames, endFrame - startFrame)
    const plane = () => Float32Array.from({ length: frameCount }, (_, index) => 0.5 * Math.sin(2 * Math.PI * 220 * (startFrame + index) / rate))
    yield { startFrame, frameCount, sampleRate: rate, channelCount: 2, planes: [plane(), plane()] }
  }
}

const session = createSampledInstrumentSession({ projectId: () => projectId, decodePages, resolveUrl: (url) => url })
const syncEngine = new AudioEngine()
const faults: string[] = []

const trackA: RuntimeTrack = { id: 'a', name: 'A', kind: 'instrument', volume: 1, clips: [] }
const trackB: RuntimeTrack = { id: 'b', name: 'B', kind: 'instrument', volume: 1, clips: [] }
const instanceIds = { a: 'instance-a', b: 'instance-b', c: 'instance-c' }

// ---- the two panes, driven by the same syncTrack calls the effects panel makes ----
const [version, setVersion] = createSignal(0)
const [paramsA, setParamsA] = createSignal(createDefaultSamplerParams())
const [paramsB, setParamsB] = createSignal(createDefaultSamplerParams())
const [paramsC, setParamsC] = createSignal(createDefaultDrumRackParams())

session.samplerBufferSync.subscribe(() => setVersion((current) => current + 1))

session.drumRackBufferSync.subscribe(() => setVersion((current) => current + 1))

const pane = (id: string) => {
  const host = document.createElement('div')
  host.id = id
  host.style.cssText = `width:960px;height:${FX_DEVICE_HEIGHT_PX}px;display:flex;margin-bottom:12px`
  document.body.append(host)

  return host
}

const hostB = pane('pane-b')
const hostC = pane('pane-c')

const noBuffers = () => undefined
const noSubscription = () => () => undefined

render(() => (
  <ColorModeProvider>
    <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
      <Sampler
        params={paramsB()}
        status={(version(), session.samplerBufferSync.getStatus('b'))}
        canWrite
        buffers={() => session.samplerBufferSync.snapshotSamplerBuffers('b', { kind: 'sampler', instanceId: instanceIds.b, params: paramsB() })}
        subscribeBuffers={session.samplerBufferSync.subscribe}
        onAddZone={() => undefined}
        onRemoveZone={() => undefined}
        onReset={() => undefined}
        onRetryZone={() => undefined}
        onUpdate={() => undefined}
        onUpdateZone={() => undefined}
        onUpdateMode={() => undefined}
      />
    </AppPreferencesProvider>
  </ColorModeProvider>
), hostB)

render(() => (
  <ColorModeProvider>
    <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
      <DeviceCollapseProvider collapsed={() => false} toggle={() => {}} contentId={() => 'drum-rack-content'} canWrite={() => true} nativeLimit={() => undefined}>
        <DrumRack
          params={paramsC()}
          targetId="c"
          canWrite
          error={(version(), session.drumRackBufferSync.getSyncError('c'))}
          onPreviewNote={() => {}}
          onAssignSampleToPad={() => {}}
          onReset={() => {}}
          onUpdatePad={() => {}}
          onUpdateInterpolation={() => {}}
          onRetry={() => {}}
          buffers={noBuffers}
          subscribeBuffers={noSubscription}
        />
      </DeviceCollapseProvider>
    </AppPreferencesProvider>
  </ColorModeProvider>
), hostC)

// Applies one instrument write the way the effects panel does and reports what the sync said.
const apply = async (work: () => Promise<EngineDisposition>) => {
  const outcome = await work().then(() => undefined, (cause) => cause instanceof Error ? cause.message : String(cause))
  setVersion((current) => current + 1)
  flush()
  await settle()

  return outcome
}

const setA = (zones: readonly SamplerZone[]) => {
  const params = { ...createDefaultSamplerParams(), zones: [...zones] }
  setParamsA(params)

  return apply(() => session.samplerBufferSync.syncTrack(syncEngine, 'a', params, instanceIds.a))
}

const setB = async (zones: readonly SamplerZone[]) => {
  const params = { ...createDefaultSamplerParams(), zones: [...zones] }
  setParamsB(params)
  flush()
  const outcome = await apply(() => session.samplerBufferSync.syncTrack(syncEngine, 'b', params, instanceIds.b))
  // Dropping the first sample on an empty Sampler opens its Simpler view.

  if (zones.length > 0) hostB.querySelector<HTMLElement>('[role="tab"]:first-child')?.click()
  await settle()

  return outcome
}

const setC = (padSample: DrumRackPadSample | undefined) => {
  const params = padSample ? assignSampleToDrumRackPad(createDefaultDrumRackParams(), 'pad-36', padSample) : createDefaultDrumRackParams()
  setParamsC(params)

  return apply(() => session.drumRackBufferSync.syncTrack(syncEngine, 'c', params, instanceIds.c))
}

const alertText = (host: HTMLElement) => host.querySelector('[role="alert"]')?.textContent ?? undefined

// ---- the live hooks, mounted on a fresh engine so the compile reads the sync's regions as they are now ----
const mountPlayback = (
  engine: AudioEngine,
  tracks: RuntimeTrack[] = [trackA],
  compile?: (transport: LivePlaybackTransport) => Promise<LivePlaybackSnapshotCompilation>,
) => {
  const [panelOpen] = createSignal(false)
  const host = document.createElement('div')
  document.body.append(host)
  let hooks: { playback: ReturnType<typeof useTimelinePlayback>; overlay: ReturnType<typeof useTimelineMidiOverlay> } | undefined

  const dispose = render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <MidiAccessProvider>
          {(() => {
            const selection = useTimelineSelectionState({ projectId: () => projectId, tracks: () => tracks })

            const playback = useTimelinePlayback(engine, undefined, undefined, {
              reportFault: (message) => faults.push(message),
              compileSnapshot: compile ?? (async (transport) => {
                const instrument: Extract<TrackInstrumentParams, { kind: 'sampler' }> = { kind: 'sampler', instanceId: instanceIds.a, params: paramsA() }
                const samplerBuffers = session.samplerBufferSync.snapshotSamplerBuffers('a', instrument)

                const compilation = compileLivePlaybackSnapshot({
                  revision: 1, bpm: 120, transport, tracks: [trackA], sidechainRoutes: [],
                  renderState: { fx: { masterVolume: 1, masterFxInstances: [], trackFx: { a: { instances: [], instrument, samplerBuffers } } }, automationEnvelopes: [] },
                })

                if (!compilation.supported) faults.push(`compile unsupported: ${compilation.reasons.join('; ')}`)

                return compilation
              }),
            })

            const overlay = useTimelineMidiOverlay({
              audioEngine: engine, tracks: () => tracks, projectId: () => projectId, bpm: () => 120, isPlaying: playback.isPlaying,
              playheadSec: playback.playheadSec, selection, dockedMidiClipId: () => null, effectsPanelOpen: panelOpen,
              portableLiveMidi: playback.portableLiveMidi,
            })

            hooks = { playback, overlay }

            return null
          })()}
        </MidiAccessProvider>
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), host)

  if (!hooks) throw new Error('The hooks did not mount.')
  const mounted = hooks
  flush()

  return { ...mounted, unmount: async () => { await mounted.playback.disposePreparedBackends(); dispose(); host.remove() } }
}

// One note on track A through a fresh rig, engine and hooks; the peak is the loudest output block while it plays.
const playA = async () => {
  const rig: Rig = await createRig()
  const restore = rig.lend()
  const mounted = mountPlayback(new AudioEngine())

  try {
    await rig.untilFrame(Math.round(rig.context.currentTime * rate) + Math.round(0.3 * rate))
    const noteFrame = Math.round(rig.context.currentTime * rate)
    const started = performance.now()
    mounted.overlay.auditionNote('a', 60, 1, auditionSec)

    while (!mounted.playback.isPortableBrowserPlaybackPrepared() && performance.now() - started < 5_000) await sleep(0)
    const preparedAfterSec = (performance.now() - started) / 1000

    await rig.untilFrame(noteFrame + Math.round((auditionSec + 0.4 + preparedAfterSec) * rate))

    return Math.max(0, ...rig.blocks.filter((block) => block.frame >= noteFrame).map((block) => block.peak))
  } finally {
    await mounted.unmount()
    restore()
    await rig.context.close()
  }
}

// The effects panel controller the product mounts, over this session's syncs. Playback compiles through its readiness, as the
// product's compiler does, so a device the budget refuses reaches the same code that loads every device before a start.
const mountController = async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const client = new QueryClient()
  let exportSnapshot: EffectsPanelExportSnapshot | undefined

  await setLocalEffect(projectId, 'a', 'instrument', { kind: 'sampler', instanceId: instanceIds.a, params: untrack(paramsA) })
  await setLocalEffect(projectId, 'b', 'instrument', { kind: 'sampler', instanceId: instanceIds.b, params: untrack(paramsB) })

  // The controller creates its owned-scope signals the way the product's panel mounts it: under a root, behind a provider.
  let dispose: () => void = () => undefined

  createFlushedRoot((end) => {
    dispose = end

    mountElement(() => createComponent(QueryClientProvider, { client, get children() {
      createEffectsPanelController({
        isOpen: () => true, spectrumProvider: () => () => () => undefined, selectedFXTarget: () => 'a', tracks: () => [trackA, trackB], sidechainRoutes: () => [],
        audioEngine: () => syncEngine, projectId: () => projectId, userId: () => undefined, playheadSec: () => 0,
        onClose: () => undefined, usesLegacyAudioEngine: () => false,
        samplerBufferSync: session.samplerBufferSync, drumRackBufferSync: session.drumRackBufferSync,
        onExportSnapshotChange: (next) => { exportSnapshot = next },
      })

      return null
    } }))
  })

  await settle()

  if (!exportSnapshot) throw new Error('The effects panel controller did not publish its snapshot.')
  const effects = exportSnapshot

  const compile = async (transport: LivePlaybackTransport): Promise<LivePlaybackSnapshotCompilation> => {
    const readiness = await effects.awaitInstrumentReadiness()

    if (!readiness) throw new Error('The controller returned no readiness lease.')

    try {
      const renderState = await createExportRenderStateSnapshot({
        projectId, userId: undefined, masterVolume: 1, cloudRows: undefined, effectsProjection: readiness.projection, externalPluginPolicy: 'native-playback',
      })

      const compilation = compileLivePlaybackSnapshot({
        revision: 1, bpm: 120, transport, tracks: [trackA, trackB], sidechainRoutes: [], renderState: readiness.hydrateInstrumentBuffers(renderState),
      })

      if (!compilation.supported) faults.push(`compile unsupported: ${compilation.reasons.join('; ')}`)

      return compilation
    } finally {
      readiness.release()
    }
  }

  return { compile, unmount: () => { dispose(); client.clear(); host.remove() } }
}

// A real transport start, stop and restart of a project whose Sampler B the budget refuses, with healthy track A beside it. A note
// on A while the transport runs is the sound; the loudest output block after each start is what the peaks hold.
const playProjectWithRefusedDevice = async () => {
  const rig: Rig = await createRig()
  const restore = rig.lend()
  const controller = await mountController()
  const mounted = mountPlayback(new AudioEngine(), [trackA, trackB], controller.compile)
  const starts: { prepared: boolean; playing: boolean; peak: number }[] = []

  try {
    for (let round = 0; round < 2; round += 1) {
      await mounted.playback.handlePlay([trackA, trackB])
      const started = performance.now()

      while (!mounted.playback.isPortableBrowserPlaybackPrepared() && performance.now() - started < 5_000) await sleep(0)
      const noteFrame = Math.round(rig.context.currentTime * rate)
      mounted.overlay.auditionNote('a', 60, 1, auditionSec)
      await rig.untilFrame(noteFrame + Math.round((auditionSec + 0.4) * rate))

      starts.push({
        prepared: mounted.playback.isPortableBrowserPlaybackPrepared(),
        playing: mounted.playback.isPlaying(),
        peak: Math.max(0, ...rig.blocks.filter((block) => block.frame >= noteFrame).map((block) => block.peak)),
      })

      mounted.playback.handleStop()
      await settle()
    }

    return starts
  } finally {
    await mounted.unmount()
    controller.unmount()
    restore()
    await rig.context.close()
  }
}

const run = async () => {
  const results: Record<string, boolean> = {}
  const budget = session.aggregateBudget
  const totalBytes = () => budget.totalBytes()
  const statusA = () => session.samplerBufferSync.getStatus('a').zones.get('zone-a')
  const aSample = sampleRef('a:30s', 'Pad 30 s.wav', 30)
  const aShort = sampleRef('a:1s', 'Click 1 s.wav', 1)
  const bLong = sampleRef('b:120s', 'Long 120 s.wav', 120)
  const cLong = sampleRef('c:120s', 'Long 120 s.wav', 120)
  const aBytes = 30 * rate * 2 * 4
  const rack30MiB = sampleRef('c:30mib', 'Pad 30 MiB.wav', 30 * mebibyte / (rate * 2 * Float32Array.BYTES_PER_ELEMENT))
  const rackOversized = sampleRef('c:70mib', 'Pad 70 MiB.wav', 70 * mebibyte / (rate * 2 * Float32Array.BYTES_PER_ELEMENT))
  const sampler20MiB = sampleRef('a:20mib', 'Sampler 20 MiB.wav', 20 * mebibyte / (rate * 2 * Float32Array.BYTES_PER_ELEMENT))
  const shortBytes = 1 * rate * 2 * 4
  const longBytes = 120 * rate * 2 * 4

  try {
    // Track A plays its sample.
    results['a-loads'] = (await setA([zone('zone-a', aSample)])) === undefined && statusA() === 'ready' && totalBytes() === aBytes
    const peakBefore = await playA()
    results['a-plays-before'] = peakBefore > soundThreshold

    // A sample nothing uses any more is only cached: the next load takes its memory.
    results['replaced-a-loads'] = (await setA([zone('zone-a', aShort)])) === undefined && totalBytes() === aBytes + shortBytes
    results['b-loads-over-cached-region'] = (await setB([zone('zone-b', bLong)])) === undefined && session.samplerBufferSync.getStatus('b').zones.get('zone-b') === 'ready'
    results['unused-a-region-evicted'] = totalBytes() === longBytes + shortBytes
    results['a-short-still-ready'] = statusA() === 'ready'
    await setB([])
    results['a-restored-over-cached-regions'] = (await setA([zone('zone-a', aSample)])) === undefined && statusA() === 'ready' && totalBytes() === aBytes

    // Track B's sample does not fit beside the one track A plays.
    const total = budget.maxBytes()
    const bError = await setB([zone('zone-b', bLong)])
    const bErrorText = alertText(hostB)
    results['b-over-budget-rejects'] = bError?.startsWith('Not enough sample memory.') === true
    results['b-error-shown-in-pane'] = bErrorText !== undefined && bErrorText === bError
    results['b-state-is-error'] = session.samplerBufferSync.getStatus('b').zones.get('zone-b') === 'error'
    results['a-stays-ready'] = statusA() === 'ready' && totalBytes() === aBytes
    const peakAfterB = await playA()
    results['a-plays-after-b-over-budget'] = peakAfterB > soundThreshold

    await setB([])
    results['removing-b-sample-clears-error'] = alertText(hostB) === undefined && session.samplerBufferSync.getStatus('b').errors.size === 0
    results['a-plays-after-b-removed'] = (await playA()) > soundThreshold

    // The same with a Drum Rack pad as the second device.
    const cError = await setC(cLong)
    const cErrorText = alertText(hostC)
    results['pad-over-budget-rejects'] = cError?.startsWith('Not enough sample memory.') === true
    results['pad-error-shown-in-pane'] = cErrorText !== undefined && cErrorText === cError
    results['a-stays-ready-beside-pad'] = statusA() === 'ready' && totalBytes() === aBytes
    results['a-plays-after-pad-over-budget'] = (await playA()) > soundThreshold
    await setC(undefined)
    results['removing-pad-sample-clears-error'] = alertText(hostC) === undefined && session.drumRackBufferSync.getSyncError('c') === undefined

    // Leave the over-budget Sampler on screen for the screenshot.
    const finalError = await setB([zone('zone-b', bLong)])
    results['b-error-shown-again'] = finalError !== undefined && alertText(hostB) === finalError

    // The refused Sampler stays in the project: the transport starts, stops and restarts, and track A sounds each time.
    const starts = await playProjectWithRefusedDevice()
    results['transport-starts-with-refused-device'] = starts.length === 2 && starts.every((start) => start.prepared && start.playing)
    results['healthy-track-sounds-after-each-start'] = starts.length === 2 && starts.every((start) => start.peak > soundThreshold)
    results['refused-device-error-stays-visible'] = finalError !== undefined && alertText(hostB) === finalError
    results['a-stays-ready-after-restarts'] = statusA() === 'ready' && totalBytes() === aBytes
    results['no-faults'] = faults.length === 0

    results['rack-30mib-sample-loads'] = await setC(rack30MiB) === undefined
    results['oversized-pad-replacement-is-refused'] = (await setC(rackOversized)) !== undefined
    results['refused-pad-replacement-releases-old-pin'] = (
      await setA([zone('zone-a', sampler20MiB)]) === undefined
      && statusA() === 'ready'
      && totalBytes() === 20 * mebibyte
    )

    Object.defineProperty(window, '__showFixtureSection', { value: (name: string) => { Object.assign(window, { __browserFixtureShown: name }) } })

    Object.defineProperty(window, '__browserFixtureData', { value: {
      budgetBytes: total, trackABytes: aBytes, trackBBytes: longBytes, soundThreshold,
      bError: bErrorText ?? null, padError: cErrorText ?? null, peakBefore, peakAfterB, faults,
    } })

    Object.defineProperty(window, '__browserFixtureResults', { value: results })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
