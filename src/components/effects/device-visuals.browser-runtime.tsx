// Page side of the device visuals E2E (driver: device-visuals.browser.test.ts). The real device components and chain meters are
// mounted over the production portable controller (worklet and WASM core); a createDeviceSignal subscribes the way the device
// panel does, and the page reads what the painters wrote to the DOM. A fixture waits by polling the page; the product code under
// test never polls.
import { createSignal, For, Match, Show, Switch } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import {
  createDefaultCompressorParams, createDefaultDrumRackParams, createDefaultGateParams, createDefaultLimiterParams, createDefaultSamplerParams,
  createDefaultSynthParams,
} from '@daw-browser/shared'
import type { JsonValue, SamplerZone } from '@daw-browser/shared'
import { deviceInstanceId } from '@daw-browser/audio-engine/device-tap'
import type { DeviceChainLevels, DeviceLevel } from '@daw-browser/audio-engine/device-tap'
import type { AudioEffectRuntimeInstance } from '@daw-browser/audio-engine/audio-engine'

import '~/index.css'
import Compressor from '~/components/effects/Compressor'
import { ChainMeter } from '~/components/effects/device-meters'
import { createDeviceSignal, DeviceSignalContext, type DeviceTapSource } from '~/components/effects/device-signal'
import DrumRack from '~/components/effects/DrumRack'
import Gate from '~/components/effects/Gate'
import Limiter from '~/components/effects/Limiter'
import Sampler from '~/components/effects/Sampler'
import Synth from '~/components/effects/Synth'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { compileLivePlaybackSnapshot, type LivePlaybackTransport } from '~/lib/live-playback-snapshot'
import { createPortableBrowserPlaybackController } from '~/lib/portable-browser-playback-controller'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'

const sampleRate = 48_000
const padNote = 36
const beats = 16

type Scene = 'chain' | 'synth' | 'drums' | 'sampler' | 'many' | 'master'

// The track each scene shows the devices of: the Synth scene is the chain track's instrument.
const trackOf: Record<Scene, string> = { chain: 'chain', synth: 'chain', drums: 'drums', sampler: 'sampler', many: 'many', master: 'master' }
const manyDevices = Array.from({ length: 16 }, (_, index) => `many-limiter-${index}`)
const masterDevices = ['master-limiter-0', 'master-limiter-1']

const notes = (trackId: string, pitch: number) => Array.from({ length: beats }, (_, beat) => ({ id: `${trackId}-n${beat}`, beat, length: 0.5, pitch, velocity: 1 }))

const clipOf = (trackId: string, pitch: number): RuntimeTrack['clips'][number] => ({
  id: `${trackId}-clip`, name: 'Notes', color: '#888', startSec: 0, duration: beats / 2, midiOffsetBeats: 0,
  midi: { wave: 'sine', notes: notes(trackId, pitch), cc: [], mappings: [] },
})

const tracks: RuntimeTrack[] = ['chain', 'drums', 'sampler', 'many'].map((id) => ({
  id, kind: 'instrument', name: id, volume: 1, clips: [clipOf(id, id === 'drums' ? padNote : 60)],
}))

// A compressor and a limiter taking gain off, then a gate shut over everything the synth plays.
const chainEffects: AudioEffectRuntimeInstance[] = [
  { id: 'compressor-1', kind: 'compressor', params: { ...createDefaultCompressorParams(), thresholdDb: -50, ratio: 8 } },
  { id: 'limiter-1', kind: 'limiter', params: { version: 1, state: { ...createDefaultLimiterParams(), gainDb: 24, ceilingDbtp: -12 } } },
  { id: 'gate-1', kind: 'gate', params: { version: 1, state: { ...createDefaultGateParams(), thresholdDb: 0 } } },
]

const manyEffects: AudioEffectRuntimeInstance[] = manyDevices.map((id) => ({ id, kind: 'limiter', params: { version: 1, state: createDefaultLimiterParams() } }))

const masterEffects: AudioEffectRuntimeInstance[] = masterDevices.map((id) => ({ id, kind: 'limiter', params: { version: 1, state: createDefaultLimiterParams() } }))

const toneBuffer = (context: AudioContext, seconds: number) => {
  const buffer = context.createBuffer(2, sampleRate * seconds, sampleRate)

  for (let channel = 0; channel < 2; channel += 1) buffer.getChannelData(channel).set(Array.from({ length: sampleRate * seconds }, (_, frame) => 0.3 * Math.sin(frame / 20)))

  return buffer
}

const sourceSample = (assetKey: string, durationSec: number): SamplerZone['sample'] => ({ assetKey, url: `/${assetKey}.wav`, sourceKind: 'upload', source: { durationSec, sampleRate, channelCount: 2 } })

const samplerZone: SamplerZone = {
  id: 'zone-1', sample: sourceSample('playhead-sample', 6), keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127, rootNote: 60, tuneCents: 0, gain: 1, pan: 0,
  roundRobinGroup: 0, roundRobinIndex: 0, playbackMode: 'one-shot', startSec: 0, endSec: 6, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'trigger',
}

const samplerParams = { ...createDefaultSamplerParams(), zones: [samplerZone] }
const drumDefaults = createDefaultDrumRackParams()
const drumPad = drumDefaults.pads[padNote]

if (!drumPad) throw new Error('The default Drum Rack has no pad on its first note.')

const drumParams = { ...drumDefaults, selectedPadId: drumPad.id, pads: drumDefaults.pads.map((pad) => pad === drumPad ? { ...pad, sample: sourceSample('device-visuals-pad', 8), endSec: 8 } : pad) }

const scaleOf = (element: Element | null, axis: 'X' | 'Y') => {
  const match = element instanceof HTMLElement ? element.style.transform.match(new RegExp(`scale${axis}\\(([-\\d.e]+)\\)`)) : null

  return match ? Number(match[1]) : 0
}

const opacityOf = (element: Element | null) => element instanceof HTMLElement ? Number(element.style.opacity || 0) : 0

const meterOf = (peak: number): DeviceLevel => ({ rms: { left: peak / 2, right: peak / 2 }, peak: { left: peak, right: peak } })

const run = async () => {
  const context = new AudioContext({ latencyHint: 'interactive', sampleRate })
  await context.resume()
  const kick = toneBuffer(context, 8)
  const zoneBuffer = toneBuffer(context, 6)

  const compileSnapshot = async (transport: LivePlaybackTransport) => compileLivePlaybackSnapshot({
    revision: 1, bpm: 120, transport, tracks,
    renderState: {
      fx: { masterVolume: 1, masterFxInstances: masterEffects, trackFx: {
        chain: { instances: chainEffects, instrument: { kind: 'synth', instanceId: 'synth-1', params: createDefaultSynthParams() } },
        many: { instances: manyEffects, instrument: { kind: 'synth', instanceId: 'synth-2', params: createDefaultSynthParams() } },
        drums: {
          instances: [],
          instrument: { kind: 'drum-rack', instanceId: 'drums-rack', params: drumParams },
          drumRackBuffers: new Map([[drumPad.id, { buffer: kick, sourceStartFrame: 0 }]]),
        },
        sampler: {
          instances: [],
          instrument: { kind: 'sampler', instanceId: 'sampler-1', params: samplerParams },
          samplerBuffers: new Map([[samplerZone.id, { buffer: zoneBuffer, sourceStartFrame: 0 }]]),
        },
      } },
      automationEnvelopes: [],
    },
    sidechainRoutes: [],
  })

  const faults: string[] = []
  const controller = createPortableBrowserPlaybackController({ compileSnapshot, getAudioContext: () => context, reportFault: (message) => faults.push(message) })
  const transport = (state: LivePlaybackTransport['state']): LivePlaybackTransport => ({ state, playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 })

  // The subscription API of the real engine, counted: a listener that is never released shows as a count above zero.
  const counts = { active: 0, peak: 0 }

  const counted = (release: () => void) => {
    counts.active += 1
    counts.peak = Math.max(counts.peak, counts.active)
    let held = true

    return () => {
      if (!held) return
      held = false
      counts.active -= 1
      release()
    }
  }

  const engine: DeviceTapSource = {
    subscribeChain: (trackId, listener) => counted(controller.subscribeDeviceChainLevels(trackId, listener)),
    subscribeActivity: (trackId, listener) => counted(controller.subscribeInstrumentActivity(trackId, listener)),
  }

  // The recorded frames of a chain with a VST3 stage, played through the same subscription API.
  const recordedChain = new Set<(levels: DeviceChainLevels | null) => void>()
  let recordedActivityListeners = 0

  const recordedSource: DeviceTapSource = {
    subscribeChain: (_trackId, listener) => {
      recordedChain.add(listener)

      return () => { recordedChain.delete(listener) }
    },
    subscribeActivity: () => {
      recordedActivityListeners += 1

      return () => { recordedActivityListeners -= 1 }
    },
  }

  const until = (label: string, predicate: () => boolean, timeoutMs = 20_000) => new Promise<void>((resolve, reject) => {
    const started = performance.now()

    const check = () => {
      if (predicate()) return resolve()

      if (performance.now() - started > timeoutMs) return reject(new Error(`Timed out waiting for ${label}. Meters ${JSON.stringify(meters())}, bars ${JSON.stringify(reductions())}.`))
      requestAnimationFrame(check)
    }

    check()
  })

  const [open, setOpen] = createSignal(true)
  const [scene, setScene] = createSignal<Scene>('chain')
  const [recorded, setRecorded] = createSignal(false)
  const noop = () => undefined
  const sceneHost = document.createElement('div')
  sceneHost.id = 'scene'
  sceneHost.style.cssText = 'padding:8px;display:flex;flex-direction:column;gap:8px;width:max-content'
  document.body.append(sceneHost)

  render(() => {
    const signal = createDeviceSignal({ source: () => engine, trackId: () => open() ? trackOf[scene()] : undefined })
    const recordedSignal = createDeviceSignal({ source: () => recordedSource, trackId: () => recorded() ? 'recorded' : undefined })

    return (
      <ColorModeProvider>
        <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
          <DeviceSignalContext value={signal}>
            <Switch>
              <Match when={scene() === 'chain'}>
                <div id="chain" class="flex h-80 items-stretch gap-3 bg-background p-1">
                  <ChainMeter device={{ builtin: 'compressor-1' }} edge="input" />
                  <div id="compressor-device" class="flex"><Compressor params={{ ...createDefaultCompressorParams(), thresholdDb: -50, ratio: 8 }} onChange={noop} effectInstanceId="compressor-1" /></div>
                  <ChainMeter device={{ builtin: 'compressor-1' }} edge="output" />
                  <div id="limiter-device" class="flex"><Limiter params={{ ...createDefaultLimiterParams(), gainDb: 24, ceilingDbtp: -12 }} effectInstanceId="limiter-1" onChange={noop} onToggleEnabled={noop} onReset={noop} /></div>
                  <ChainMeter device={{ builtin: 'limiter-1' }} edge="output" />
                  <div id="gate-device" class="flex"><Gate params={{ ...createDefaultGateParams(), thresholdDb: 0 }} tracks={[]} targetId="chain" effectInstanceId="gate-1" onSourceChange={noop} onChange={noop} onToggleEnabled={noop} onReset={noop} /></div>
                  <ChainMeter device={{ builtin: 'gate-1' }} edge="output" />
                </div>
              </Match>
              <Match when={scene() === 'synth'}>
                <div id="synth-device" class="flex h-96"><Synth params={createDefaultSynthParams()} onChange={noop} instanceId="synth-1" /></div>
              </Match>
              <Match when={scene() === 'drums'}>
                <div id="drums-device" class="flex h-[420px] w-[640px]">
                  <DrumRack
                    params={drumParams}
                    targetId="drums"
                    canWrite
                    onPreviewNote={noop}
                    onAssignSampleToPad={noop}
                    onReset={noop}
                    onUpdatePad={noop}
                    onUpdateInterpolation={noop}
                    onRetry={noop}
                    buffers={() => new Map([['device-visuals-pad', { buffer: kick, sourceStartFrame: 0 }]])}
                    subscribeBuffers={() => noop}
                  />
                </div>
              </Match>
              <Match when={scene() === 'sampler'}>
                <div id="sampler-device" class="flex h-[330px] w-[960px]">
                  <Sampler
                    params={samplerParams}
                    canWrite
                    buffers={() => new Map([[samplerZone.id, { buffer: zoneBuffer, sourceStartFrame: 0 }]])}
                    subscribeBuffers={() => noop}
                    onAddZone={noop}
                    onRemoveZone={noop}
                    onReset={noop}
                    onRetryZone={noop}
                    onUpdate={noop}
                    onUpdateZone={noop}
                    onUpdateMode={noop}
                  />
                </div>
              </Match>
              <Match when={scene() === 'master'}>
                <div id="master" class="flex h-24 items-stretch gap-3">
                  <ChainMeter device={{ builtin: masterDevices[0] ?? '' }} edge="input" />
                  <For each={masterDevices}>{(id) => (
                    <>
                      <div class="flex w-8 items-center justify-center border border-border text-2xs">{id.slice(-1)}</div>
                      <ChainMeter device={{ builtin: id }} edge="output" />
                    </>
                  )}</For>
                </div>
              </Match>
              <Match when={scene() === 'many'}>
                <div id="many" class="flex h-24 items-stretch gap-3">
                  <ChainMeter device={{ builtin: manyDevices[0] ?? '' }} edge="input" />
                  <For each={manyDevices}>{(id) => (
                    <>
                      <div class="flex w-8 items-center justify-center border border-border text-2xs">{id.slice(-2)}</div>
                      <ChainMeter device={{ builtin: id }} edge="output" />
                    </>
                  )}</For>
                </div>
              </Match>
            </Switch>
          </DeviceSignalContext>
          <Show when={recorded()}>
            <DeviceSignalContext value={recordedSignal}>
              <div id="recorded" class="flex h-24 items-stretch gap-3">
                <ChainMeter device={{ builtin: 'before' }} edge="output" />
                <ChainMeter device={{ external: 0 }} edge="output" />
                <ChainMeter device={{ builtin: 'after' }} edge="output" />
              </div>
            </DeviceSignalContext>
          </Show>
        </AppPreferencesProvider>
      </ColorModeProvider>
    )
  }, sceneHost)

  const query = (selector: string) => [...sceneHost.querySelectorAll(selector)]
  const levelOf = (meter: Element) => Math.max(...[...meter.querySelectorAll('[data-meter-fill]')].map((fill) => scaleOf(fill, 'Y')))
  const meters = () => query('#chain [data-device-meter], #many [data-device-meter], #master [data-device-meter]').map(levelOf)
  const recordedLevels = () => query('#recorded [data-device-meter]').map(levelOf)
  const reductions = () => Object.fromEntries(query('[data-gain-reduction-fill]').map((fill) => [fill.getAttribute('data-gain-reduction-fill') ?? '', scaleOf(fill, 'X')]))
  const padFlash = (note: number) => opacityOf(sceneHost.querySelector(`[data-pad-flash="${note}"]`))
  const lamp = () => opacityOf(sceneHost.querySelector('[data-voice-lamp]'))

  const playheads = () => query('[data-playhead]').map((line) => ({
    opacity: opacityOf(line),
    x: line instanceof HTMLElement ? Number(line.style.transform.match(/translateX\(([-\d.]+)%\)/)?.[1] ?? 0) : 0,
  }))

  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  const show = async (next: Scene) => {
    setScene(next)
    await until(`the ${next} scene`, () => sceneHost.querySelector(`#${next === 'many' || next === 'master' || next === 'chain' ? next : `${next}-device`}`) !== null)
  }

  // 1. The synth chain playing: a compressor, a limiter and a gate that closes.
  if (await controller.start(transport('playing')) !== 'started') throw new Error(`The portable controller did not start: ${faults.join(' | ')}`)
  await show('chain')
  await until('moving meters and gain reduction', () => meters().length === 4 && meters().slice(0, 3).every((level) => level > 0.05) && Object.values(reductions()).filter((value) => value > 0.05).length >= 3)
  const playing = { meters: meters(), reductions: reductions(), subscriptions: counts.active }
  results['playing: a chain of three devices has four meters (before the first, after each)'] = playing.meters.length === 4
  results['playing: the meters before and between devices move'] = playing.meters.slice(0, 3).every((level) => level > 0.05)
  results['playing: the meter after the closed gate is quieter than the one before it'] = (playing.meters[3] ?? 1) < (playing.meters[2] ?? 0)
  results['playing: the Compressor, Limiter and Gate bars move'] = Object.values(playing.reductions).filter((value) => value > 0.05).length >= 3
  results['playing: the signal is measured with one chain and one activity subscription'] = playing.subscriptions === 2
  data.playing = playing

  // 2. Stop: the gain reduction and the meters fall back although nothing says so.
  await controller.pause(0)
  await controller.ensurePrepared(transport('paused'))
  await until('the meters and the bars to fall back', () => meters().every((level) => level < 0.01) && Object.values(reductions()).every((value) => value < 0.02), 15_000)
  results['stopped: the gain reduction bars fall back to zero'] = Object.values(reductions()).every((value) => value < 0.02)
  results['stopped: the meters fall to silence'] = meters().every((level) => level < 0.01)
  data.stopped = { meters: meters(), reductions: reductions() }

  // 3. A live note with the transport stopped flashes its pad, and only its pad.
  await show('drums')
  results['a chain with no devices has no meters'] = query('[data-device-meter]').length === 0
  const live = controller.startLiveNote({ trackId: 'drums', pitch: padNote, velocity: 1 })
  await until('the pad flash', () => padFlash(padNote) > 0.5)
  const flashes = { lit: padFlash(padNote), neighbour: padFlash(padNote + 1) }
  results['live: the played pad lights while the transport is stopped'] = flashes.lit > 0.5 && !controller.isActive()
  results['live: another pad stays dark'] = flashes.neighbour < 0.05

  if (live) controller.releaseLiveNote(live)
  await until('the pad to go dark', () => padFlash(padNote) < 0.02)
  results['live: the pad goes dark'] = padFlash(padNote) < 0.02
  data.pad = flashes

  // 4. The Sampler playhead appears while the voice sounds and clears when it ends.
  await show('sampler')
  const held = controller.startLiveNote({ trackId: 'sampler', pitch: 60, velocity: 1 })
  await until('a playhead', () => playheads().some((line) => line.opacity > 0.5 && line.x > 0))
  const first = playheads().find((line) => line.opacity > 0.5)
  await until('the playhead to move', () => playheads().some((line) => line.opacity > 0.5 && line.x > (first?.x ?? 0) + 1))
  results['live: the Sampler playhead appears over the waveform'] = first !== undefined
  results['live: the playhead moves with the sample'] = playheads().some((line) => line.opacity > 0.5 && line.x > (first?.x ?? 0))

  if (held) controller.releaseLiveNote(held)
  await until('the playhead to clear', () => playheads().every((line) => line.opacity < 0.02), 30_000)
  results['live: the playhead clears when the voice ends'] = playheads().every((line) => line.opacity < 0.02)
  data.playhead = { opacity: first?.opacity ?? 0, x: first?.x ?? 0 }

  // 5. The Synth's lamp is lit while a voice sounds.
  await show('synth')
  const voice = controller.startLiveNote({ trackId: 'chain', pitch: 60, velocity: 1 })
  await until('the voice lamp', () => lamp() > 0.5)
  results['live: the Synth voice lamp lights while a voice sounds'] = lamp() > 0.5

  if (voice) controller.releaseLiveNote(voice)
  await until('the voice lamp to go dark', () => lamp() < 0.5, 30_000)
  results['live: the voice lamp goes dark after the release'] = lamp() < 0.5

  // 6. Switching track: sixteen devices, seventeen meters, every one reading its own stage.
  await show('many')
  await controller.pause(0)
  await controller.ensurePrepared(transport('paused'))
  const started = await controller.start(transport('playing'))

  if (started !== 'started') throw new Error(`The controller did not start for the sixteen devices: ${String(started)} ${faults.join(' | ')}`)
  await until('seventeen moving meters', () => meters().length === 17 && meters().every((level) => level > 0.05))
  results['many: sixteen devices have seventeen meters and every one moves'] = meters().length === 17 && meters().every((level) => level > 0.05)
  results['switch: the new track is measured with the same two subscriptions'] = counts.active === 2
  data.many = { meters: meters().length, subscriptions: counts.active }

  // 6b. The master chain is measured through the same subscription, and the measurement follows the selection between master and track.
  await show('master')
  await until('three moving meters on the master chain', () => meters().length === 3 && meters().every((level) => level > 0.05))
  results['master: two master devices have three meters and every one moves'] = meters().length === 3 && meters().every((level) => level > 0.05)
  results['master: the master is measured with the same two subscriptions'] = counts.active === 2
  data.master = { meters: meters(), subscriptions: counts.active }

  await show('many')
  await until('the track chain after the master', () => meters().length === 17 && meters().every((level) => level > 0.05))
  results['master to track: the measurement moves to the track'] = meters().length === 17 && counts.active === 2

  await show('master')
  await until('the master chain again', () => meters().length === 3 && meters().every((level) => level > 0.05))
  results['track to master: the measurement returns to the master'] = meters().length === 3 && counts.active === 2

  await show('many')

  // 7. Closing the panel releases the tap and the meters let go.
  setOpen(false)
  await until('the meters to fall silent after closing', () => meters().every((level) => level < 0.01), 15_000)
  results['close: the subscriptions are released'] = counts.active === 0
  results['close: no meter keeps the last frame'] = meters().every((level) => level < 0.01)
  setOpen(true)
  await until('the tap to be taken again', () => counts.active === 2 && meters().some((level) => level > 0.05))
  results['reopen: the meters move again'] = meters().some((level) => level > 0.05)

  // 8. Churn: switching track many times never leaves a listener behind.
  for (const next of ['chain', 'drums', 'many', 'sampler', 'chain', 'many', 'drums'] as const) await show(next)
  setOpen(false)
  await until('every subscription to be released', () => counts.active === 0)
  results['churn: no subscription survives switching track and closing'] = counts.active === 0 && counts.peak <= 4
  data.subscriptions = { ...counts }

  // 9. A VST3 stage (instanceId 0) between two built-in devices, found by its order in the chain.
  setRecorded(true)
  await until('the recorded chain', () => recordedChain.size === 1 && query('#recorded [data-device-meter]').length === 3)

  const frame = (peak: number): DeviceChainLevels => ({ stages: [
    { instanceId: deviceInstanceId('before'), stageIndex: 0, gainReductionDb: 0, input: meterOf(peak), output: meterOf(peak) },
    { instanceId: 0, stageIndex: 1, gainReductionDb: 0, input: meterOf(peak), output: meterOf(peak * 0.8) },
    { instanceId: deviceInstanceId('after'), stageIndex: 2, gainReductionDb: 0, input: meterOf(peak * 0.8), output: meterOf(peak * 0.6) },
  ] })

  // The recorded frames arrive at the pace of the core's, 30 Hz, for as long as the fixture plays them.
  const player = setInterval(() => { for (const listener of recordedChain) listener(frame(0.5)) }, 33)

  await until('the recorded meters', () => recordedLevels().every((level) => level > 0.2))
  results['vst3: a stage the host renders itself has a meter that moves'] = recordedLevels().every((level) => level > 0.2)
  clearInterval(player)
  await until('the recorded meters to fall back once frames stop', () => recordedLevels().every((level) => level < 0.01), 15_000)
  results['vst3: the meters fall back when the frames stop'] = recordedLevels().every((level) => level < 0.01)
  setRecorded(false)
  await until('the recorded subscription to be released', () => recordedChain.size === 0 && recordedActivityListeners === 0)
  results['vst3: the recorded subscription is released'] = recordedChain.size === 0 && recordedActivityListeners === 0

  await controller.pause(0)
  results['the controller reported no fault'] = faults.length === 0
  data.faults = faults

  Object.assign(window, { __browserFixtureResults: results, __browserFixtureData: data })

  // The screenshots: each scene is put back on screen in a state worth looking at and held there while the driver captures it.
  let stopScene = noop

  const present = async (name: string) => {
    stopScene()
    stopScene = noop
    setOpen(true)
    await controller.pause(0)
    await controller.ensurePrepared(transport('paused'))

    if (name === 'chain') {
      await show('chain')
      await controller.start(transport('playing'))
      await until('the chain to be playing', () => meters().length === 4 && meters().slice(0, 3).every((level) => level > 0.05) && Object.values(reductions()).filter((value) => value > 0.2).length >= 3)
    }

    if (name === 'drums') {
      await show('drums')

      // A pad lights for a fraction of a second, so the note is struck again while the driver captures.
      const strike = setInterval(() => {
        const note = controller.startLiveNote({ trackId: 'drums', pitch: padNote, velocity: 1 })

        if (note) controller.releaseLiveNote(note)
      }, 120)

      stopScene = () => { clearInterval(strike) }

      await until('a lit pad', () => padFlash(padNote) > 0.5)
    }

    if (name === 'sampler') {
      await show('sampler')
      const note = controller.startLiveNote({ trackId: 'sampler', pitch: 60, velocity: 1 })
      stopScene = () => { if (note) controller.releaseLiveNote(note) }

      await until('a playhead', () => playheads().some((line) => line.opacity > 0.5 && line.x > 5))
    }

    if (name === 'synth') {
      await show('synth')
      const note = controller.startLiveNote({ trackId: 'chain', pitch: 60, velocity: 1 })
      stopScene = () => { if (note) controller.releaseLiveNote(note) }

      await until('a lit lamp', () => lamp() > 0.5)
    }

    Object.assign(window, { __browserFixtureShown: name })
  }

  Object.assign(window, {
    __fixtureShow: (name: string) => { void present(name).catch((error) => Object.assign(window, { __browserFixtureError: String(error) })) },
    __browserFixtureReady: true,
  })
}

run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
