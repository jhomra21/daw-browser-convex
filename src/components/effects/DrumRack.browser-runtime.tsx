import { FX_DEVICE_HEIGHT_PX } from '~/lib/timeline-utils'
import { createSignal } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { assignSampleToDrumRackPad, createDefaultDrumRackParams, type DrumRackPadParams } from '@daw-browser/shared'
import { compilePortableDrumRackConfiguration } from '@daw-browser/audio-engine/portable-session-compiler'
import type { PortableAssetRegistryInput } from '@daw-browser/audio-engine/portable-session-types'
import type { SampledInstrumentBuffer } from '@daw-browser/audio-engine/sampled-instrument-region'

import DrumRack from '~/components/effects/DrumRack'
import { DeviceCollapseProvider } from '~/components/timeline/create-effects-panel-device-collapse'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { publishScenarios, settle } from '~/test-support/modulation-panel-fixture'

const sample = { assetKey: 'kick', url: 'memory:kick', sourceKind: 'upload' as const, source: { durationSec: 1, sampleRate: 48_000, channelCount: 1 } }

const registry: PortableAssetRegistryInput = {
  projectGeneration: 1,
  assets: ['kick'].map((projectAssetId) => ({
    projectAssetId, portableAssetId: `asset:${projectAssetId}:1`, projectGeneration: 1,
    handle: { slot: 1, generation: 1 }, decoded: { sampleRateHz: 48_000, channelCount: 1, frameCount: 48_000 },
  })),
}

const audioBuffer = new AudioBuffer({ length: 48_000, sampleRate: 48_000, numberOfChannels: 1 })

audioBuffer.getChannelData(0).set(Array.from({ length: 48_000 }, (_, frame) => Math.sin(frame / 9) * Math.exp(-frame / 9000)))

const sampledBuffer: SampledInstrumentBuffer = { buffer: audioBuffer, sourceStartFrame: 0 }

const run = async () => {
  const scenarios: Record<string, boolean> = {}
  // Pads 5, 36, 37, 100 and 101 hold samples; the selected pad shows its waveform.
  const withSamples = { ...[5, 36, 37, 100, 101].reduce((params, note) => assignSampleToDrumRackPad(params, `pad-${note}`, sample), createDefaultDrumRackParams()), selectedPadId: 'pad-36' }
  const [params, setParams] = createSignal(withSamples)
  let current = withSamples
  const host = document.createElement('div')
  host.style.cssText = `width:640px;height:${FX_DEVICE_HEIGHT_PX}px;display:flex`
  document.body.append(host)

  const commit = (padId: string, updates: Partial<DrumRackPadParams>) => {
    current = { ...current, pads: current.pads.map((pad) => pad.id === padId ? { ...pad, ...updates } : pad) }
    setParams(current)
  }

  render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <DeviceCollapseProvider collapsed={() => false} toggle={() => {}} contentId={() => 'drum-rack-content'} canWrite={() => true} nativeLimit={() => undefined}>
          <DrumRack
            params={params()}
            targetId="track"
            canWrite
            onPreviewNote={() => {}}
            onAssignSampleToPad={() => {}}
            onReset={() => {}}
            onUpdatePad={commit}
            onUpdateInterpolation={() => {}}
            onRetry={() => {}}
            buffers={() => new Map(current.pads.filter((pad) => pad.sample).map((pad) => [pad.sample?.assetKey ?? '', sampledBuffer]))}
            subscribeBuffers={() => () => {}}
          />
        </DeviceCollapseProvider>
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), host)
  await settle()

  const overview = () => host.querySelector<HTMLElement>('[role="slider"][aria-label="Pad Overview"]')
  const padButtons = () => [...host.querySelectorAll<HTMLButtonElement>('button')].filter((button) => button.parentElement?.className.includes('grid-cols-4') && button.querySelector('span.truncate') !== null)
  // The note labels of the grid, reading order: top row first.
  const notes = () => padButtons().map((button) => button.querySelector('div > span')?.textContent?.trim())
  const windowText = () => overview()?.getAttribute('aria-valuetext')
  const sampleCells = () => [...(overview()?.querySelectorAll('[data-has-sample="true"]') ?? [])]
  const rowsInWindow = () => overview()?.querySelectorAll('[data-in-window="true"]').length

  const control = (name: string) => {
    const element = host.querySelector<HTMLElement>(`[aria-label="${name}"]`)

    if (!element) throw new Error(`Missing Drum Rack control: ${name}`)

    return element
  }

  const setKey = async (name: string, key: string) => {
    control(name).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    await settle()
  }

  const pad = (note: number) => current.pads.find((item) => item.note === note)

  const compiled = () => compilePortableDrumRackConfiguration('track', 'drums:fixture', current, registry).state

  const compiledZone = (note: number) => compiled().zones.find((zone) => zone.keyLow === note)

  const press = async (row: number) => {
    const bounds = overview()?.getBoundingClientRect()

    if (!bounds) return
    overview()?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: bounds.left + 4, clientY: bounds.top + ((31 - row) + 0.5) * (bounds.height / 32), pointerId: 1, buttons: 1 }))
    await settle()
  }

  scenarios['the-grid-shows-16-pads'] = padButtons().length === 16
  scenarios['the-default-window-is-notes-36-to-51'] = windowText() === 'C2 to D#3' && overview()?.getAttribute('aria-valuenow') === '36'
  scenarios['the-grid-puts-the-highest-row-on-top'] = notes().slice(0, 4).join() === 'C3,C#3,D3,D#3' && notes().slice(12).join() === 'C2,C#2,D2,D#2'
  scenarios['the-overview-lists-all-128-pads'] = (overview()?.querySelectorAll('[data-has-sample]').length ?? 0) === 128
  scenarios['the-overview-marks-the-pads-that-hold-samples'] = sampleCells().length === 5
  scenarios['the-overview-highlights-the-4-rows-of-the-window'] = rowsInWindow() === 4

  await press(0)
  scenarios['pressing-the-bottom-row-moves-the-window-to-notes-0-to-15'] = overview()?.getAttribute('aria-valuenow') === '0' && padButtons().length === 16
    && windowText() === 'C-1 to D#0' && notes().slice(12).join() === 'C-1,C#-1,D-1,D#-1'

  await press(31)
  scenarios['pressing-the-top-row-stops-the-window-at-notes-112-to-127'] = overview()?.getAttribute('aria-valuenow') === '112'

  await press(25)
  scenarios['pressing-a-row-puts-the-window-start-on-that-row'] = overview()?.getAttribute('aria-valuenow') === '100'
    && padButtons().filter((button) => button.querySelector('span.rounded-full') !== null).length === 2

  overview()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  await settle()
  scenarios['arrow-down-moves-the-window-one-row-down'] = overview()?.getAttribute('aria-valuenow') === '96'

  setParams((current) => ({ ...current, selectedPadId: 'pad-5' }))
  await settle()
  scenarios['selecting-a-pad-outside-the-window-moves-the-window-to-it'] = overview()?.getAttribute('aria-valuenow') === '4'
  setParams((current) => ({ ...current, selectedPadId: 'pad-8' }))
  await settle()
  scenarios['selecting-a-pad-inside-the-window-leaves-it-where-it-is'] = overview()?.getAttribute('aria-valuenow') === '4'

  setParams((current) => ({ ...current, selectedPadId: 'pad-36' }))
  await settle()
  await setKey('Gain', 'Home')
  const gainMin = pad(36)
  scenarios['gain-home-writes-minus-70-db-and-compiles-to-silence'] = gainMin?.gainDb === -70 && compiledZone(36)?.gain === 0
  await setKey('Gain', 'End')
  scenarios['gain-end-writes-24-db-and-compiles-to-linear-gain'] = pad(36)?.gainDb === 24 && Math.abs((compiledZone(36)?.gain ?? 0) - 10 ** (24 / 20)) < 1e-9

  await setKey('Detune', 'End')
  scenarios['detune-end-writes-50-cents-on-top-of-transpose'] = pad(36)?.detuneCents === 50 && compiledZone(36)?.tuneCents === (pad(36)?.transpose ?? 0) * 100 + 50

  await setKey('Attack', 'End')
  await setKey('Hold', 'End')
  await setKey('Decay', 'End')
  scenarios['attack-hold-and-decay-write-and-compile-the-pad-envelope'] = pad(36)?.attackMs === 1000
    && pad(36)?.holdMs === undefined && pad(36)?.decayMs === 10_000
    && compiledZone(36)?.padEnvelope?.attackMs === 1000 && compiledZone(36)?.padEnvelope?.holdMs === null
    && compiledZone(36)?.padEnvelope?.decayMs === 10_000 && control('Hold').getAttribute('aria-valuetext') === '∞'

  await setKey('Vel>Vol', 'Home')
  scenarios['velocity-to-volume-home-compiles-a-velocity-floor-of-one'] = pad(36)?.velocityToVolume === 0 && compiledZone(36)?.velocityFloor === 1

  control('Reverse C2: off').click()
  await settle()
  scenarios['reverse-on-compiles-reverse'] = pad(36)?.reverse === true && compiledZone(36)?.reverse === true

  control('Solo C2: off').click()
  await settle()
  scenarios['solo-compiles-only-the-soloed-sampled-pad'] = pad(36)?.solo === true && compiled().zones.map((zone) => zone.keyLow).join() === '36'
  control('Mute C2: off').click()
  await settle()
  scenarios['mute-wins-over-solo-and-compiles-no-zones'] = pad(36)?.mute === true && compiled().zones.length === 0

  const readOnlyHost = document.createElement('div')
  readOnlyHost.style.cssText = `width:640px;height:${FX_DEVICE_HEIGHT_PX}px;display:flex`
  document.body.append(readOnlyHost)
  render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <DeviceCollapseProvider collapsed={() => false} toggle={() => {}} contentId={() => 'drum-rack-readonly'} canWrite={() => false} nativeLimit={() => undefined}>
          <DrumRack
            params={current}
            targetId="readonly-track"
            canWrite={false}
            onPreviewNote={() => {}}
            onAssignSampleToPad={() => {}}
            onReset={() => {}}
            onUpdatePad={() => {}}
            onUpdateInterpolation={() => {}}
            onRetry={() => {}}
            buffers={() => new Map([['kick', sampledBuffer]])}
            subscribeBuffers={() => () => {}}
          />
        </DeviceCollapseProvider>
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), readOnlyHost)
  await settle()

  const readonlySliders = [...readOnlyHost.querySelectorAll<HTMLElement>('[role="slider"]')]
    .filter((element) => element.getAttribute('aria-label') !== 'Pad Overview')

  const readonlyToggles = [...readOnlyHost.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')]
  scenarios['read-only-pad-controls-are-disabled'] = readonlySliders.length === 8
    && readonlySliders.every((element) => element.getAttribute('aria-disabled') === 'true')
    && readonlyToggles.length === 4 && readonlyToggles.every((element) => element.disabled)
  readOnlyHost.remove()

  // Leave the captured artifact on a sampled pad with its waveform and populated controls.
  setParams({ ...current, selectedPadId: 'pad-36' })
  await settle()

  publishScenarios(scenarios)
}

void run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error) }) })
