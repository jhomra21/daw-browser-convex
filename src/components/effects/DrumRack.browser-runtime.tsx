import { createSignal } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { assignSampleToDrumRackPad, createDefaultDrumRackParams } from '@daw-browser/shared'

import DrumRack from '~/components/effects/DrumRack'
import { DeviceCollapseProvider } from '~/components/timeline/create-effects-panel-device-collapse'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { publishScenarios, settle } from '~/test-support/modulation-panel-fixture'

const sample = { assetKey: 'kick', url: '', sourceKind: 'upload' as const, source: { durationSec: 1, sampleRate: 48000, channelCount: 1 } }

const run = async () => {
  const scenarios: Record<string, boolean> = {}
  // Pads 5, 100 and 101 hold samples; the selected pad, 36, is empty so the panel needs no waveform context.
  const withSamples = { ...[5, 100, 101].reduce((params, note) => assignSampleToDrumRackPad(params, `pad-${note}`, sample), createDefaultDrumRackParams()), selectedPadId: 'pad-36' }
  const [params, setParams] = createSignal(withSamples)
  const host = document.createElement('div')
  host.style.cssText = 'width:640px;height:420px;display:flex'
  document.body.append(host)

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
            onUpdatePad={() => {}}
            onUpdateInterpolation={() => {}}
            onRetry={() => {}}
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
  scenarios['the-overview-marks-the-pads-that-hold-samples'] = sampleCells().length === 3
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

  publishScenarios(scenarios)
}

void run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error) }) })
