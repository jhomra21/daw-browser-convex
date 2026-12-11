import { FX_DEVICE_HEIGHT_PX } from '~/lib/timeline-utils'
import { createSignal } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { isAudioCoreSamplerInstrumentState } from '@daw-browser/audio-core-contract'
import { compilePortableSamplerConfiguration } from '@daw-browser/audio-engine/portable-session-compiler'
import type { PortableAssetRegistryInput } from '@daw-browser/audio-engine/portable-session-types'
import type { SampledInstrumentBuffer } from '@daw-browser/audio-engine/sampled-instrument-region'
import {
  applySamplerZoneEdit, createDefaultSamplerParams, INSTRUMENT_CONTRACTS, INSTRUMENT_PARAMS_VERSION, migrateEffectRowParams,
  isJsonObject, normalizeTrackInstrumentParams, persistedProcessorSnapshotSchema, serializeSamplerParams, type DrumRackPadSample, type JsonValue, type SamplerParams, type SamplerZone,
} from '@daw-browser/shared'

import Sampler from '~/components/effects/Sampler'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { publishScenarios, settle } from '~/test-support/modulation-panel-fixture'

const SAMPLE_RATE = 48_000
const DURATION_SEC = 2
const SAMPLE_FRAMES = SAMPLE_RATE * DURATION_SEC

// Four decaying bursts half a second apart, so the waveform has landmarks to place the markers against.
const createSampleBuffer = () => {
  const buffer = new AudioBuffer({ length: SAMPLE_FRAMES, sampleRate: SAMPLE_RATE, numberOfChannels: 1 })
  const channel = buffer.getChannelData(0)

  for (let frame = 0; frame < SAMPLE_FRAMES; frame++) {
    const sinceBurst = (frame % (SAMPLE_RATE / 2)) / SAMPLE_RATE

    channel[frame] = 0.8 * Math.exp(-sinceBurst * 14) * Math.sin(2 * Math.PI * (180 + 60 * Math.floor(frame / (SAMPLE_RATE / 2))) * sinceBurst)
  }

  return buffer
}

const sample = (assetKey: string, name: string): DrumRackPadSample => ({
  assetKey, name, url: `blob:simpler-fixture/${assetKey}`, sourceKind: 'upload', source: { durationSec: DURATION_SEC, sampleRate: SAMPLE_RATE, channelCount: 1 },
})

// What dropping a sample on the panel creates.
const droppedZone = (id: string, assetKey: string, name: string): SamplerZone => ({
  id, sample: sample(assetKey, name), keyLow: 0, keyHigh: 127, velocityLow: 1, velocityHigh: 127, rootNote: 60, tuneCents: 0, gain: 1, pan: 0,
  roundRobinGroup: 0, roundRobinIndex: 0, playbackMode: 'one-shot', startSec: 0, endSec: DURATION_SEC, crossfadeSec: 0, chokeGroup: 0, envelopeMode: 'trigger',
})

const registry: PortableAssetRegistryInput = {
  projectGeneration: 1,
  assets: ['kick', 'snare'].map((projectAssetId, index) => ({
    projectAssetId, portableAssetId: `asset:${projectAssetId}:1`, projectGeneration: 1, handle: { slot: index + 1, generation: 1 },
    decoded: { sampleRateHz: SAMPLE_RATE, channelCount: 1, frameCount: SAMPLE_FRAMES },
  })),
}

// The session state the portable core would be given, or undefined when the graph contract (the JS mirror of the core's validation) refuses it.
const compiled = (params: SamplerParams) => {
  try {
    const { state } = compilePortableSamplerConfiguration('track', 'instrument:fixture', params, registry)

    return isAudioCoreSamplerInstrumentState(state) ? state : undefined
  } catch {
    return undefined
  }
}

const leaves = (value: JsonValue, path: string, into: Map<string, string>) => {
  if (isJsonObject(value) || Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) leaves(child, path === '' ? key : `${path}.${key}`, into)
  } else into.set(path, JSON.stringify(value))

  return into
}

// The leaf paths whose value differs between two params.
const changedPaths = (before: SamplerParams, after: SamplerParams) => {
  const left = leaves(JSON.parse(JSON.stringify(before)), '', new Map())
  const right = leaves(JSON.parse(JSON.stringify(after)), '', new Map())

  return [...new Set([...left.keys(), ...right.keys()])].filter((path) => left.get(path) !== right.get(path)).sort()
}

const sameSet = (actual: readonly string[], expected: readonly string[]) => JSON.stringify([...actual].sort()) === JSON.stringify([...expected].sort())

const near = (actual: number | undefined, expected: number) => actual !== undefined && Math.abs(actual - expected) < 1e-9

// A real pointer is never active for a synthetic event, so the browser would refuse the capture the drag asks for.
const capture = Element.prototype.setPointerCapture

Element.prototype.setPointerCapture = function (pointerId) {
  try { capture.call(this, pointerId) } catch { /* synthetic pointer */ }
}

const buffer = createSampleBuffer()
const buffers = (zones: readonly SamplerZone[]): ReadonlyMap<string, SampledInstrumentBuffer> => new Map(zones.map((zone) => [zone.id, { buffer, sourceStartFrame: 0 }]))

const mountSampler = async (id: string, initial: SamplerParams, canWrite = true) => {
  let current = initial
  const writes: string[] = []
  const [params, setParams] = createSignal(initial)
  const host = document.createElement('div')
  host.id = id
  host.style.cssText = `width:960px;height:${FX_DEVICE_HEIGHT_PX}px;display:flex;margin-bottom:12px`
  document.body.append(host)

  const commit = (next: SamplerParams, writer: string) => {
    writes.push(writer)
    current = next
    setParams(next)
  }

  render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <Sampler
          params={params()}
          canWrite={canWrite}
          buffers={() => buffers(params().zones)}
          subscribeBuffers={() => () => undefined}
          onAddZone={(zone) => commit({ ...current, zones: [...current.zones, zone] }, 'add-zone')}
          onRemoveZone={(zoneId) => commit({ ...current, zones: current.zones.filter((zone) => zone.id !== zoneId) }, 'remove-zone')}
          onReset={() => undefined}
          onRetryZone={() => undefined}
          onUpdate={(updates) => commit(INSTRUMENT_CONTRACTS.sampler.normalizeParams({ ...current, ...updates }), 'params')}
          onUpdateZone={(zoneId, updates) => commit(INSTRUMENT_CONTRACTS.sampler.normalizeParams({
            ...current, zones: current.zones.map((zone) => zone.id === zoneId ? applySamplerZoneEdit(zone, updates) : zone),
          }), zoneId)}
          onUpdateMode={(playback, zoneId, updates) => commit(INSTRUMENT_CONTRACTS.sampler.normalizeParams({
            ...current, playback, zones: current.zones.map((zone) => zone.id === zoneId ? applySamplerZoneEdit(zone, updates) : zone),
          }), 'mode')}
        />
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), host)
  await settle()

  const find = (name: string) => host.querySelector<HTMLElement>(`[aria-label="${name}"]`)

  const control = (name: string) => {
    const element = find(name)

    if (!element) throw new Error(`The panel has no control named "${name}".`)

    return element
  }

  const key = (name: string, keyName: string) => control(name).dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }))

  const choose = async (chooser: string, choice: string) => {
    control(chooser).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    await settle()
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((element) => element.textContent?.trim() === choice)
    item?.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }))
    await settle()
  }

  // Runs one gesture and returns the leaf paths of the params it wrote.
  const act = async (gesture: () => void | Promise<void>) => {
    const before = current
    await gesture()
    await settle()

    return changedPaths(before, current)
  }

  const set = (updates: Partial<SamplerParams>) => act(() => commit(INSTRUMENT_CONTRACTS.sampler.normalizeParams({ ...current, ...updates }), 'params'))
  const press = (name: string) => act(() => { control(name).click() })
  const setKey = (name: string, keyName: string) => act(() => { key(name, keyName) })

  // Drags a flag to a fraction of the sample's width and reports the writes seen before and after the release.
  const drag = async (flag: string, fraction: number) => {
    const flagBox = control(flag).getBoundingClientRect()
    const track = control(flag).parentElement?.getBoundingClientRect()

    if (!track) throw new Error('The flag has no track.')
    const before = current
    const writesBefore = writes.length
    control(flag).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: flagBox.left + flagBox.width / 2, clientY: flagBox.top + 5, pointerId: 1 }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: track.left + track.width * (fraction / 2), pointerId: 1 }))
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: track.left + track.width * fraction, pointerId: 1 }))
    await settle()
    const writesDuringDrag = writes.length - writesBefore
    window.dispatchEvent(new PointerEvent('pointerup', { clientX: track.left + track.width * fraction, pointerId: 1, bubbles: true }))
    await settle()

    return { changed: changedPaths(before, current), writesDuringDrag, writesAfterRelease: writes.length - writesBefore }
  }

  const pressed = (name: string) => find(name)?.getAttribute('aria-pressed')
  const valueText = (name: string) => find(name)?.getAttribute('aria-valuetext')
  const disabled = (name: string) => find(name)?.getAttribute('aria-disabled') === 'true' || find(name)?.hasAttribute('disabled') === true
  const sliderNames = () => [...host.querySelectorAll('[role="slider"]')].map((element) => element.getAttribute('aria-label') ?? '')
  const chooserText = (name: string) => find(name)?.textContent?.trim()

  const zoneAt = (index: number) => {
    const zone = current.zones[index]

    if (!zone) throw new Error(`The sampler has no zone ${index}.`)

    return zone
  }

  const tab = (name: string) => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) => element.textContent?.trim() === name)

  const painted = async () => {
    const canvas = host.querySelector('canvas')

    for (let attempt = 0; attempt < 200; attempt++) {
      const context = canvas?.getContext('2d')
      const pixels = canvas && context ? context.getImageData(0, 0, canvas.width, canvas.height).data : undefined
      const area = canvas ? canvas.width * canvas.height : 0

      // The unloaded canvas shows grid hatching in the theme's grid colour; a drawn waveform is far denser.
      if (pixels && pixels.reduce((count, value, index) => index % 4 === 3 && value > 0 ? count + 1 : count, 0) > area * 0.03) return true
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }

    return false
  }

  // The panel keeps every box inside its device, with no text wider than its box.
  const layout = () => {
    const panel = host.firstElementChild?.getBoundingClientRect()
    const hostBox = host.getBoundingClientRect()
    const clipped = [...host.querySelectorAll<HTMLElement>('*')].filter((element) => element.clientWidth > 0 && element.scrollWidth > element.clientWidth)

    return { fits: panel !== undefined && panel.right <= hostBox.right + 0.5 && panel.bottom <= hostBox.bottom + 0.5, clipped: clipped.length === 0 }
  }

  const sliderDump = () => Object.fromEntries(sliderNames().map((name) => [name, valueText(name)]))
  const toggleDump = () => Object.fromEntries([...host.querySelectorAll('button[aria-pressed]')].map((element) => [element.getAttribute('aria-label') ?? element.textContent, element.getAttribute('aria-pressed')]))

  return {
    host, writes, set, params: () => current, find, control, key, choose, act, press, setKey, drag, pressed, valueText, disabled, sliderNames, chooserText, zoneAt,
    tab, painted, layout, sliderDump, toggleDump,
    doubleClick: (name: string) => act(() => { control(name).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) }),
  }
}

const withZone = (zone: SamplerZone): SamplerParams => ({ ...createDefaultSamplerParams(), zones: [zone] })

const run = async () => {
  const scenarios: Record<string, boolean> = {}
  const kick = droppedZone('zone-kick', 'kick', 'kick.wav')
  const snare = droppedZone('zone-snare', 'snare', 'snare.wav')

  // One sample dropped on the panel, edited through every control.
  const panel = await mountSampler('simpler', withZone(kick))
  const { control, find, press, setKey, drag, choose, act, doubleClick } = panel
  const zone = () => panel.zoneAt(0)
  const state = () => compiled(panel.params())
  const coreZone = () => state()?.zones[0]

  scenarios['a-one-zone-sampler-opens-in-the-simpler-view'] = panel.tab('Simpler')?.getAttribute('aria-selected') === 'true' && find('Start') !== null && find('Low key') === null
  scenarios['the-waveform-of-the-zones-sample-is-painted'] = await panel.painted()
  scenarios['a-new-sampler-defaults-to-classic'] = panel.pressed('Classic mode') === 'true' && panel.pressed('1-Shot mode') === 'false'
  scenarios['the-dropped-zone-is-a-contract-valid-trigger-one-shot'] = coreZone()?.envelopeMode === 'trigger' && coreZone()?.playbackMode === 'one-shot'

  // Mode: Classic releases at note-off (Gate), 1-Shot plays out (Trigger). Gate beside Trigger is still 1-Shot; it plays like Classic with Loop off.
  const modeWritesBefore = panel.writes.length
  await press('1-Shot mode')
  scenarios['switching-simpler-mode-is-one-project-edit'] = panel.writes.length - modeWritesBefore === 1
  scenarios['gate-writes-only-the-envelope-mode-and-stays-in-the-1-shot-view'] = sameSet(await press('Envelope mode: trigger'), ['zones.0.envelopeMode'])
    && zone().envelopeMode === 'gate' && zone().playbackMode === 'one-shot' && coreZone()?.envelopeMode === 'gate' && panel.pressed('1-Shot mode') === 'true' && find('Envelope mode: gate') !== null

  const gatedOneShot = await mountSampler('one-shot-gate-reload', INSTRUMENT_CONTRACTS.sampler.normalizeParams({
    ...panel.params(),
    playback: 'one-shot',
    zones: [{ ...zone(), envelopeMode: 'gate' }],
  }))

  scenarios['one-shot-gate-remains-selected-after-normalize-and-reload'] = gatedOneShot.pressed('1-Shot mode') === 'true'
    && gatedOneShot.pressed('Classic mode') === 'false' && gatedOneShot.find('Envelope mode: gate') !== null
  // Each panel stacks below the last; the screenshot panels must stay inside the viewport.
  gatedOneShot.host.remove()
  scenarios['trigger-writes-only-the-envelope-mode'] = sameSet(await press('Envelope mode: gate'), ['zones.0.envelopeMode']) && zone().envelopeMode === 'trigger' && coreZone()?.envelopeMode === 'trigger'
  scenarios['classic-restores-gate-and-shows-loop-and-no-trigger-toggle'] = sameSet(await press('Classic mode'), ['playback', 'zones.0.envelopeMode'])
    && panel.params().playback === 'classic' && zone().playbackMode === 'one-shot' && zone().envelopeMode === 'gate' && panel.pressed('Classic mode') === 'true' && panel.pressed('Loop') === 'false' && find('Envelope mode: gate') === null && find('Loop start') === null
  scenarios['1-shot-persists-playback-and-triggers-a-one-shot'] = sameSet(await press('1-Shot mode'), ['playback', 'zones.0.envelopeMode']) && panel.params().playback === 'one-shot' && zone().envelopeMode === 'trigger' && panel.pressed('1-Shot mode') === 'true'
  // Live: "One-Shot Mode is strictly monophonic", so it shows neither Voices nor Retrig, and compiles one voice.
  scenarios['1-shot-is-monophonic-and-hides-voices-and-retrig'] = find('Voices') === null && find('Retrigger') === null && state()?.voiceCapacity === 1 && panel.params().polyphony > 1
  await press('Classic mode')

  // Loop on: the whole range loops forward, Fade is 0.
  scenarios['loop-on-writes-a-forward-loop-over-the-whole-range'] = sameSet(await press('Loop'), ['zones.0.playbackMode', 'zones.0.loopStartSec', 'zones.0.loopEndSec'])
    && zone().playbackMode === 'forward-loop' && zone().loopStartSec === 0 && zone().loopEndSec === DURATION_SEC && zone().envelopeMode === 'gate'
    && coreZone()?.loopStartFrame === 0 && coreZone()?.loopEndFrame === SAMPLE_FRAMES && panel.pressed('Loop') === 'true'
  scenarios['the-loop-flags-appear-with-loop-on'] = find('Loop start') !== null && find('Loop end') !== null && find('Fade') !== null && !panel.disabled('Fade')

  // Markers: a drag previews, writes once on release and only the marker's own fields; every drag lands inside what the core accepts.
  const startDrag = await drag('Start', 0.1)
  scenarios['start-writes-once-on-release-and-pushes-the-loop-start-with-it'] = startDrag.writesDuringDrag === 0 && startDrag.writesAfterRelease === 1
    && sameSet(startDrag.changed, ['zones.0.startSec', 'zones.0.loopStartSec']) && near(zone().startSec, 0.2) && near(zone().loopStartSec, 0.2) && state() !== undefined
  const loopEndDrag = await drag('Loop end', 0.5)
  scenarios['loop-end-writes-only-the-loop-end'] = sameSet(loopEndDrag.changed, ['zones.0.loopEndSec']) && near(zone().loopEndSec, 1) && near(zone().endSec, 2) && loopEndDrag.writesAfterRelease === 1
  const loopStartDrag = await drag('Loop start', 0.3)
  scenarios['loop-start-writes-only-the-loop-start'] = sameSet(loopStartDrag.changed, ['zones.0.loopStartSec']) && near(zone().loopStartSec, 0.6) && loopStartDrag.writesAfterRelease === 1
  const endDrag = await drag('End', 0.9)
  scenarios['end-writes-only-the-end-and-leaves-the-loop-end'] = sameSet(endDrag.changed, ['zones.0.endSec']) && near(zone().endSec, 1.8) && near(zone().loopEndSec, 1)

  await drag('Loop start', 0.95)
  scenarios['loop-start-dragged-past-loop-end-stops-short-of-it'] = (zone().loopStartSec ?? 0) < (zone().loopEndSec ?? 0) && near(zone().loopEndSec, 1) && near(zone().loopStartSec, 1 - 2 / SAMPLE_RATE) && state() !== undefined
  await drag('Loop end', 0)
  scenarios['loop-end-dragged-before-loop-start-stops-just-after-it'] = (zone().loopEndSec ?? 0) > (zone().loopStartSec ?? 0) && near(zone().loopEndSec, 1) && state() !== undefined
  await drag('Loop start', 0.3)
  await drag('Start', 0.99)
  scenarios['start-dragged-past-the-loop-pushes-the-loop-start-and-stops-before-the-loop-end'] = near(zone().startSec, 1 - 2 / SAMPLE_RATE) && (zone().loopStartSec ?? 0) >= zone().startSec && (zone().loopStartSec ?? 0) < (zone().loopEndSec ?? 0) && state() !== undefined
  await drag('Start', -0.5)
  scenarios['start-dragged-left-of-the-sample-stops-at-zero'] = zone().startSec === 0
  await drag('End', 0.01)
  scenarios['end-dragged-before-the-loop-stops-after-the-loop-start'] = (zone().endSec ?? 0) >= (zone().loopStartSec ?? 0) + 2 / SAMPLE_RATE && (zone().loopEndSec ?? 0) <= (zone().endSec ?? 0) && state() !== undefined
  await drag('End', 1.5)
  scenarios['end-dragged-right-of-the-sample-stops-at-its-length'] = zone().endSec === DURATION_SEC && state() !== undefined
  await drag('Loop start', 0.25)
  await drag('Loop end', 0.75)

  const escapeBefore = panel.writes.length
  control('Loop end').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: control('Loop end').getBoundingClientRect().left + 6, pointerId: 1 }))
  window.dispatchEvent(new PointerEvent('pointermove', { clientX: control('Loop end').getBoundingClientRect().left + 40, pointerId: 1 }))
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await settle()
  scenarios['escape-cancels-a-marker-drag-without-a-write'] = panel.writes.length === escapeBefore && near(zone().loopEndSec, 1.5)

  const nudge = await setKey('Loop end', 'ArrowLeft')
  scenarios['a-marker-key-nudges-one-millisecond-in-one-write'] = sameSet(nudge, ['zones.0.loopEndSec']) && near(zone().loopEndSec, 1.499)
  await setKey('Loop end', 'End')
  scenarios['a-marker-end-key-goes-to-the-largest-valid-value'] = near(zone().loopEndSec, zone().endSec ?? 0)

  // Fade: any fade makes a crossfade loop; the core refuses one longer than half the loop.
  const fadeMax = await setKey('Fade', 'End')
  scenarios['fade-at-its-maximum-is-half-the-loop-and-a-crossfade-loop'] = sameSet(fadeMax, ['zones.0.playbackMode', 'zones.0.crossfadeSec']) && zone().playbackMode === 'crossfade-loop'
    && near(zone().crossfadeSec, ((zone().loopEndSec ?? 0) - (zone().loopStartSec ?? 0)) / 2) && state() !== undefined
    && (coreZone()?.crossfadeFrameCount ?? Infinity) <= Math.floor(((coreZone()?.loopEndFrame ?? 0) - (coreZone()?.loopStartFrame ?? 0)) / 2)
  await drag('Loop start', 0.99)
  scenarios['a-loop-marker-cannot-shrink-the-loop-below-twice-the-fade'] = (zone().loopEndSec ?? 0) - (zone().loopStartSec ?? 0) >= 2 * zone().crossfadeSec - 1e-9 && state() !== undefined
  await drag('Start', 0.99)
  scenarios['start-cannot-shrink-the-loop-below-twice-the-fade'] = (zone().loopEndSec ?? 0) - (zone().loopStartSec ?? 0) >= 2 * zone().crossfadeSec - 1e-9 && state() !== undefined
  await drag('Start', 0)
  await drag('Loop start', 0.25)
  await setKey('Fade', 'Home')
  scenarios['fade-at-zero-is-a-plain-forward-loop'] = zone().playbackMode === 'forward-loop' && zone().crossfadeSec === 0 && coreZone()?.crossfadeFrameCount === 0 && coreZone()?.playbackMode === 'forward-loop'
  await setKey('Fade', 'ArrowUp')
  scenarios['the-smallest-fade-is-a-valid-crossfade-loop'] = zone().playbackMode === 'crossfade-loop' && near(zone().crossfadeSec, 0.001) && coreZone()?.crossfadeFrameCount === 48 && state() !== undefined
  await setKey('Fade', 'PageUp')

  // Switching modes never leaves a zone the core refuses.
  const toOneShot = await press('1-Shot mode')
  scenarios['1-shot-on-a-crossfade-loop-drops-the-loop-and-the-fade'] = zone().playbackMode === 'one-shot' && zone().envelopeMode === 'trigger' && zone().crossfadeSec === 0
    && zone().loopStartSec === undefined && toOneShot.includes('playback') && state() !== undefined && coreZone()?.envelopeMode === 'trigger' && find('Loop start') === null && find('Loop') === null
  await press('Classic mode')
  await press('Loop')
  scenarios['classic-loop-on-again-after-1-shot-restores-a-valid-whole-range-loop'] = zone().playbackMode === 'forward-loop' && near(zone().loopStartSec, zone().startSec) && near(zone().loopEndSec, zone().endSec ?? 0) && state() !== undefined
  await press('Loop')
  scenarios['loop-off-leaves-a-releasing-one-shot-without-loop-fields'] = zone().playbackMode === 'one-shot' && zone().envelopeMode === 'gate' && zone().loopStartSec === undefined && zone().crossfadeSec === 0 && state() !== undefined
  await press('Loop')

  // Zone controls.
  scenarios['gain-writes-the-zone-gain'] = sameSet(await setKey('Gain', 'End'), ['zones.0.gain']) && zone().gain === 4 && coreZone()?.gain === 4 && panel.valueText('Gain') === '12.0 dB'
  await setKey('Gain', 'Home')
  scenarios['gain-at-its-floor-reads-minus-infinity'] = zone().gain === 0 && panel.valueText('Gain') === '-inf dB'
  scenarios['double-click-resets-the-gain'] = sameSet(await doubleClick('Gain'), ['zones.0.gain']) && zone().gain === 1
  scenarios['pan-writes-the-zone-pan'] = sameSet(await setKey('Pan', 'End'), ['zones.0.pan']) && zone().pan === 1 && coreZone()?.pan === 1 && panel.valueText('Pan') === 'R100'
  await doubleClick('Pan')
  scenarios['transpose-writes-whole-semitones-into-the-tune'] = sameSet(await setKey('Transpose', 'ArrowUp'), ['zones.0.tuneCents']) && zone().tuneCents === 100 && coreZone()?.tuneCents === 100 && panel.valueText('Transpose') === '+1 st'
  scenarios['detune-writes-cents-on-top-of-the-transpose'] = sameSet(await setKey('Detune', 'ArrowUp'), ['zones.0.tuneCents']) && zone().tuneCents === 101 && panel.valueText('Detune') === '+1 ct' && panel.valueText('Transpose') === '+1 st'
  await setKey('Transpose', 'ArrowUp')
  scenarios['transpose-keeps-the-detune'] = zone().tuneCents === 201 && panel.valueText('Transpose') === '+2 st' && panel.valueText('Detune') === '+1 ct'
  await setKey('Transpose', 'Home')
  await setKey('Detune', 'Home')
  scenarios['transpose-and-detune-at-their-floors-stay-inside-the-cents-the-core-accepts'] = zone().tuneCents === -4800 && state() !== undefined && coreZone()?.tuneCents === -4800
  await doubleClick('Transpose')
  await doubleClick('Detune')
  scenarios['double-click-resets-transpose-and-detune'] = zone().tuneCents === 0

  // Whole-sampler controls.
  scenarios['voices-writes-the-polyphony'] = sameSet(await setKey('Voices', 'Home'), ['polyphony']) && panel.params().polyphony === 1 && state()?.voiceCapacity === 1 && sameSet(await setKey('Voices', 'End'), ['polyphony']) && panel.params().polyphony === 32 && state()?.voiceCapacity === 32
  scenarios['retrig-writes-the-retrigger-flag'] = sameSet(await press('Retrigger'), ['retrigger']) && panel.params().retrigger === false && state()?.retrigger === false && panel.pressed('Retrigger') === 'false'
  await press('Retrigger')
  scenarios['interpolation-writes-the-interpolation'] = sameSet(await act(() => choose('Interpolation', 'Best')), ['interpolation']) && panel.params().interpolation === 'best' && state()?.interpolation === 'best' && panel.chooserText('Interpolation') === 'Best'
  scenarios['filter-type-writes-the-filter-mode'] = sameSet(await act(() => choose('Filter type', 'High-pass')), ['filterMode']) && panel.params().filterMode === 'highpass' && state()?.filterMode === 'highpass'
  scenarios['filter-toggle-off-disables-filter-controls'] = sameSet(await press('Filter enabled'), ['filterEnabled'])
    && panel.params().filterEnabled === false && state()?.filterEnabled === false
    && ['Filter type', 'Frequency', 'Resonance', 'Filter envelope amount'].every((name) => panel.disabled(name))
  await press('Filter enabled')
  scenarios['filter-frequency-writes-the-cutoff-across-its-range'] = sameSet(await setKey('Frequency', 'Home'), ['filterFrequencyHz']) && panel.params().filterFrequencyHz === 20 && state()?.filterCutoffHz === 20
    && sameSet(await setKey('Frequency', 'ArrowUp'), ['filterFrequencyHz']) && sameSet(await setKey('Frequency', 'End'), ['filterFrequencyHz']) && panel.params().filterFrequencyHz === 20_000
  scenarios['filter-resonance-writes-percent-and-compiles-the-q-curve'] = sameSet(await setKey('Resonance', 'End'), ['filterResonance']) && panel.params().filterResonance === 1 && state()?.filterResonance === 30
    && sameSet(await setKey('Resonance', 'Home'), ['filterResonance']) && panel.params().filterResonance === 0 && state()?.filterResonance === 0.5
  scenarios['filter-envelope-amount-writes-the-filter-envelope-amount'] = sameSet(await setKey('Filter envelope amount', 'End'), ['filterEnvelope.amount']) && state()?.filterEnvelopeAmount === 1
    && sameSet(await setKey('Filter envelope amount', 'Home'), ['filterEnvelope.amount']) && state()?.filterEnvelopeAmount === -1

  // Sustain moves to the other end of its range, since it already sits at one end by default.
  const adsr = async (prefix: 'Filter' | 'Amp', field: 'filterEnvelope' | 'ampEnvelope', sustainKey: 'Home' | 'End', sustain: 0 | 1) => {
    await press(`${prefix} envelope`)
    const reads = () => panel.params()[field]
    const attack = await setKey(`${prefix} Attack`, 'End')
    const decay = await setKey(`${prefix} Decay`, 'End')
    const sustainWrite = await setKey(`${prefix} Sustain`, sustainKey)
    const release = await setKey(`${prefix} Release`, 'End')

    return sameSet(attack, [`${field}.attackSec`]) && sameSet(decay, [`${field}.decaySec`]) && sameSet(sustainWrite, [`${field}.sustain`]) && sameSet(release, [`${field}.releaseSec`])
      && reads().attackSec === 60 && reads().decaySec === 60 && reads().sustain === sustain && reads().releaseSec === 60
  }

  scenarios['filter-adsr-writes-the-filter-envelope-and-reaches-the-core'] = await adsr('Filter', 'filterEnvelope', 'End', 1)
    && state()?.filterAttackMs === 60_000 && state()?.filterDecayMs === 60_000 && state()?.filterSustain === 1 && state()?.filterReleaseMs === 60_000
  scenarios['amp-adsr-writes-the-amp-envelope-and-reaches-the-core'] = await adsr('Amp', 'ampEnvelope', 'Home', 0)
    && state()?.ampAttackMs === 60_000 && state()?.ampDecayMs === 60_000 && state()?.ampSustain === 0 && state()?.ampReleaseMs === 60_000

  scenarios['the-lfo-knobs-are-disabled-while-the-lfo-is-off'] = ['Rate', 'Pitch', 'LFO filter depth', 'LFO amp depth', 'LFO pan depth'].every((name) => panel.disabled(name)) && panel.pressed('LFO enabled') === 'false'
  scenarios['lfo-on-writes-the-flag-and-enables-its-knobs'] = sameSet(await press('LFO enabled'), ['lfo.enabled']) && state()?.lfoEnabled === true && !panel.disabled('Rate') && !panel.disabled('LFO pan depth')
  scenarios['lfo-rate-writes-the-frequency'] = sameSet(await setKey('Rate', 'End'), ['lfo.frequencyHz']) && state()?.lfoRateHz === 100 && sameSet(await setKey('Rate', 'Home'), ['lfo.frequencyHz']) && state()?.lfoRateHz === 0.01
  scenarios['lfo-pitch-writes-the-pitch-depth'] = sameSet(await setKey('Pitch', 'End'), ['lfo.pitchCents']) && state()?.lfoPitchCents === 2400
  scenarios['lfo-filter-writes-the-filter-depth'] = sameSet(await setKey('LFO filter depth', 'End'), ['lfo.filterHz']) && state()?.lfoFilterHz === 20_000
  scenarios['lfo-amp-writes-the-amp-depth'] = sameSet(await setKey('LFO amp depth', 'End'), ['lfo.amp']) && state()?.lfoAmplitude === 1
  scenarios['lfo-pan-writes-the-pan-depth'] = sameSet(await setKey('LFO pan depth', 'End'), ['lfo.pan']) && state()?.lfoPan === 1

  scenarios['every-slider-of-the-simpler-view-is-one-the-scenarios-drove'] = sameSet(panel.sliderNames(), [
    'Start', 'End', 'Loop start', 'Loop end', 'Gain', 'Pan', 'Transpose', 'Detune', 'Fade', 'Voices', 'Frequency', 'Resonance', 'Filter envelope amount',
    'Amp Attack', 'Amp Decay', 'Amp Sustain', 'Amp Release',
    'Rate', 'Pitch', 'LFO filter depth', 'LFO amp depth', 'LFO pan depth',
  ])
  scenarios['the-simpler-view-fits-its-device-and-clips-no-text'] = panel.layout().fits && panel.layout().clipped

  // Saved with the project and loaded back: the stored row migrates and normalizes to the same params, and a fresh panel reads the same controls.
  const stored = JSON.parse(serializeSamplerParams(panel.params()))
  const row = { kind: 'sampler', instanceId: 'instrument:fixture', params: stored }
  const snapshot = persistedProcessorSnapshotSchema.safeParse({ kind: 'instrument', params: row })
  const loaded = normalizeTrackInstrumentParams(migrateEffectRowParams('instrument', row, INSTRUMENT_PARAMS_VERSION.sampler))
  scenarios['the-saved-row-satisfies-the-persisted-snapshot-schema'] = snapshot.success
  scenarios['the-params-survive-the-project-serializer'] = loaded?.kind === 'sampler' && JSON.stringify(loaded.params) === JSON.stringify(panel.params())

  if (loaded?.kind !== 'sampler') throw new Error('The stored sampler did not load.')
  const reloaded = await mountSampler('reloaded', loaded.params)
  scenarios['a-reloaded-panel-reads-every-control-as-the-saved-one'] = JSON.stringify(reloaded.sliderDump()) === JSON.stringify(panel.sliderDump())
    && JSON.stringify(reloaded.toggleDump()) === JSON.stringify(panel.toggleDump()) && reloaded.chooserText('Interpolation') === panel.chooserText('Interpolation') && reloaded.chooserText('Filter type') === panel.chooserText('Filter type')
  scenarios['a-reloaded-panel-compiles-to-the-same-session-state'] = JSON.stringify(compiled(loaded.params)) === JSON.stringify(state())

  // A project that cannot be written to.
  const locked = await mountSampler('locked', withZone(snare), false)
  await locked.setKey('Gain', 'End')
  await locked.setKey('Start', 'End')
  locked.control('1-Shot mode').click()
  await settle()
  scenarios['a-read-only-sampler-writes-nothing'] = locked.writes.length === 0 && locked.disabled('1-Shot mode') && locked.disabled('Start') && locked.disabled('Interpolation')

  // An empty sampler opens on its zone table, so its instrument controls are in reach before a sample is dropped.
  const empty = await mountSampler('empty', createDefaultSamplerParams())

  scenarios['an-empty-sampler-opens-on-the-zone-table-with-its-controls'] = empty.tab('Zones')?.getAttribute('aria-selected') === 'true'
    && empty.find('Interpolation') !== null && empty.find('Interpolation')?.tagName === 'SELECT'
  empty.host.remove()

  // A multisample opens on its zone table; the Simpler view edits the zone it names and nothing else.
  const multi = await mountSampler('zones', { ...createDefaultSamplerParams(), zones: [kick, snare] })
  const zoneOne = () => multi.zoneAt(0)
  const zoneTwo = () => multi.zoneAt(1)
  scenarios['a-multi-zone-sampler-opens-on-the-zone-table'] = multi.tab('Zones')?.getAttribute('aria-selected') === 'true' && multi.host.querySelectorAll('[aria-label="Low key"]').length === 2 && multi.find('Start') === null && multi.find('Interpolation') !== null
  const zoneHeader = multi.host.querySelector('div.grid[class*="tracking-wide"]')
  const zoneHeaderLabels = [...(zoneHeader?.children ?? [])].map((element) => element.textContent?.trim())
  scenarios['zone-table-labels-every-column'] = JSON.stringify(zoneHeaderLabels) === JSON.stringify(['Sample', 'Key Lo', 'Key Hi', 'Vel Lo', 'Vel Hi', 'Root', 'Mode', 'Env', 'Status', ''])

  multi.tab('Simpler')?.click()
  await settle()
  scenarios['the-simpler-view-of-a-multisample-names-the-zone-it-edits'] = multi.chooserText('Zone') === 'kick.wav' && multi.find('Start') !== null
  const kickDrag = await multi.drag('Start', 0.25)
  scenarios['a-marker-drag-edits-the-named-zone-and-not-the-other'] = sameSet(kickDrag.changed, ['zones.0.startSec']) && near(zoneOne().startSec, 0.5) && multi.writes.at(-1) === 'zone-kick'
  await multi.act(() => multi.choose('Zone', 'snare.wav'))
  scenarios['choosing-another-zone-shows-that-zones-values'] = near(Number(multi.find('Start')?.getAttribute('aria-valuenow')), 0) && multi.chooserText('Zone') === 'snare.wav'
  const snareGain = await multi.setKey('Gain', 'End')
  scenarios['a-control-edits-the-chosen-zone-and-not-the-other'] = sameSet(snareGain, ['zones.1.gain']) && zoneTwo().gain === 4 && zoneOne().gain === 1 && zoneOne().startSec === 0.5
  await multi.press('Classic mode')
  await multi.press('Loop')
  scenarios['loop-on-in-simpler-reaches-the-zone-table-row'] = zoneTwo().playbackMode === 'forward-loop' && (() => {
    multi.tab('Zones')?.click()

    return true
  })()
  await settle()
  const rows = [...multi.host.querySelectorAll('div.grid')]
  const modeSelect = (index: number) => rows[index + 1]?.querySelector<HTMLSelectElement>('select:not([aria-label])')
  scenarios['the-zone-table-shows-what-the-simpler-view-wrote'] = modeSelect(1)?.value === 'forward-loop' && modeSelect(0)?.value === 'one-shot'

  const select = modeSelect(1)

  if (select) {
    select.value = 'one-shot'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }

  await settle()
  multi.tab('Simpler')?.click()
  await settle()
  scenarios['a-zone-table-edit-shows-in-the-simpler-view'] = zoneTwo().playbackMode === 'one-shot' && multi.pressed('Loop') === 'false' && multi.find('Loop start') === null
  multi.tab('Zones')?.click()
  await settle()
  scenarios['the-zones-view-keeps-its-voices-interpolation-and-drop-area'] = multi.find('Interpolation') !== null && multi.host.textContent?.includes('Drop samples to add zones') === true && multi.host.textContent?.includes('Cache') === false && multi.host.textContent?.includes('Lazy') === false

  // Screenshot panels: the same real controls, set to values that read well.
  const classic = await mountSampler('classic', withZone(kick))
  await classic.press('Classic mode')
  await classic.press('Loop')
  await classic.drag('Loop start', 0.25)
  await classic.drag('Loop end', 0.75)
  await classic.setKey('Fade', 'Home')

  for (let step = 0; step < 15; step++) await classic.setKey('Fade', 'PageUp')
  await classic.drag('Start', 0.05)
  await classic.drag('End', 0.95)
  await classic.set({
    filterFrequencyHz: 2400, filterResonance: Math.log(3 / 0.5) / Math.log(60), filterMode: 'lowpass', lfo: { enabled: true, frequencyHz: 4.5, pitchCents: 35, filterHz: 800, amp: 0.2, pan: 0.3 },
    ampEnvelope: { attackSec: 0.02, decaySec: 0.4, sustain: 0.7, releaseSec: 0.8, amount: 1 }, filterEnvelope: { attackSec: 0.005, decaySec: 0.6, sustain: 0.2, releaseSec: 0.3, amount: 0.45 },
  })
  const oneShot = await mountSampler('one-shot', withZone(snare))
  await oneShot.press('1-Shot mode')
  scenarios['the-screenshot-panels-paint-their-waveforms-and-fit'] = await classic.painted() && await oneShot.painted() && classic.layout().fits && classic.layout().clipped && oneShot.layout().fits && oneShot.layout().clipped
    && classic.params().zones[0].playbackMode !== 'one-shot' && oneShot.params().zones[0].envelopeMode === 'trigger'

  publishScenarios(scenarios)
}

void run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error?.stack ?? error) }) })
