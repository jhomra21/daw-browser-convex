import { FX_DEVICE_HEIGHT_PX } from '~/lib/timeline-utils'
import { createSignal } from 'solid-js'
import { render } from '@solidjs/web'
import { ColorModeProvider } from '@kobalte/core/color-mode'
import { createDefaultGranularParams, normalizeGranularParams, type GranularParams } from '@daw-browser/shared'

import Granular from '~/components/effects/Granular'
import { AppPreferencesProvider } from '~/context/app-preferences'
import { defaultAppPreferences } from '~/lib/preferences/app-preferences'
import { publishScenarios, settle } from '~/test-support/modulation-panel-fixture'

const run = async () => {
  let current = createDefaultGranularParams()
  const writes: Partial<GranularParams>[] = []
  const [params, setParams] = createSignal(current)
  const host = document.createElement('div')
  host.id = 'granular-host'
  host.style.cssText = `width:1220px;height:${FX_DEVICE_HEIGHT_PX}px;display:flex`
  document.body.append(host)

  // A second panel nobody touches: the screenshot of the default state is taken from it, after the scenarios ran on the first.
  const pristine = document.createElement('div')
  pristine.id = 'granular-default-host'
  pristine.style.cssText = 'width:1220px;display:flex;margin-top:8px'
  document.body.append(pristine)

  render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <Granular
          params={params()}
          canWrite
          onReset={() => undefined}
          onRetry={() => undefined}
          onUpdate={(updates) => {
            writes.push(updates)
            current = normalizeGranularParams({ ...current, ...updates })
            setParams(current)
          }}
        />
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), host)

  render(() => (
    <ColorModeProvider>
      <AppPreferencesProvider initialPreferences={defaultAppPreferences}>
        <Granular params={createDefaultGranularParams()} canWrite onReset={() => undefined} onRetry={() => undefined} onUpdate={() => undefined} />
      </AppPreferencesProvider>
    </ColorModeProvider>
  ), pristine)
  await settle()

  const knob = (name: string) => {
    const element = host.querySelector<HTMLElement>(`[aria-label="${name}"]`)

    if (!element) throw new Error(`The panel has no knob named "${name}".`)

    return element
  }

  // A keyboard hold commits when the key is released.
  const press = async (name: string, key: string) => {
    const before = current
    const writesBefore = writes.length
    knob(name).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    knob(name).dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }))
    await settle()

    return { before, after: current, writes: writes.length - writesBefore }
  }

  const scenarios: Record<string, boolean> = {}

  // Each gesture must change only its own param.
  const only = (before: GranularParams, after: GranularParams, changed: Partial<GranularParams>) =>
    JSON.stringify(after) === JSON.stringify(normalizeGranularParams({ ...before, ...changed }))

  const volume = await press('Volume', 'End')
  scenarios['volume-end-writes-12-db-only'] = volume.after.volumeDb === 12 && only(volume.before, volume.after, { volumeDb: 12 }) && volume.writes === 1

  const attack = await press('Attack', 'End')
  scenarios['attack-end-writes-60-s-only'] = attack.after.ampEnvelope.attackSec === 60
    && only(attack.before, attack.after, { ampEnvelope: { ...attack.before.ampEnvelope, attackSec: 60 } }) && attack.writes === 1

  const release = await press('Release', 'End')
  scenarios['release-end-writes-60-s-only'] = release.after.ampEnvelope.releaseSec === 60
    && only(release.before, release.after, { ampEnvelope: { ...release.before.ampEnvelope, releaseSec: 60 } }) && release.writes === 1

  const keyFollow = await press('Key', 'Home')
  scenarios['key-home-writes-0-only'] = keyFollow.after.keyFollow === 0 && only(keyFollow.before, keyFollow.after, { keyFollow: 0 }) && keyFollow.writes === 1

  const velocity = await press('Velocity to volume', 'Home')
  scenarios['vel-vol-home-writes-0-only'] = velocity.after.velocityToVolume === 0
    && only(velocity.before, velocity.after, { velocityToVolume: 0 }) && velocity.writes === 1

  const jitter = await press('Jitter', 'End')
  scenarios['jitter-end-writes-100-percent-only'] = jitter.after.jitter === 1 && only(jitter.before, jitter.after, { jitter: 1 }) && jitter.writes === 1

  const speed = await press('Scan speed', 'End')
  scenarios['scan-speed-end-writes-4-only'] = speed.after.scanSpeed === 4 && only(speed.before, speed.after, { scanSpeed: 4 }) && speed.writes === 1

  const distance = await press('Scan distance', 'End')
  scenarios['scan-distance-end-writes-100-percent-only'] = distance.after.scanDistance === 1
    && only(distance.before, distance.after, { scanDistance: 1 }) && distance.writes === 1

  // Every other continuous knob, each driven to a limit.
  const limits: [string, string, Partial<GranularParams>][] = [
    ['grain-size-end-writes-1000-ms-only', 'Grain size', { grainSizeMs: 1000 }],
    ['density-end-writes-200-hz-only', 'Density', { densityHz: 200 }],
    ['position-end-writes-1-only', 'Position', { position: 1 }],
    ['spray-end-writes-2-s-only', 'Spray', { spray: 2 }],
    ['transpose-end-writes-48-st-only', 'Transpose', { pitchSemitones: 48 }],
    ['spread-end-writes-100-percent-only', 'Spread', { stereoSpread: 1 }],
    ['reverse-end-writes-100-percent-only', 'Reverse', { reverseProbability: 1 }],
    ['shape-end-writes-1-only', 'Shape', { 'shape': 1 }],
  ]

  for (const [name, label, changed] of limits) {
    const result = await press(label, 'End')
    scenarios[name] = only(result.before, result.after, changed) && result.writes === 1 && JSON.stringify(result.after) !== JSON.stringify(result.before)
  }

  const skewHome = await press('Shape', 'Home')
  scenarios['shape-home-writes-0-only'] = skewHome.after['shape'] === 0 && only(skewHome.before, skewHome.after, { 'shape': 0 }) && skewHome.writes === 1

  const decay = await press('Decay', 'End')
  scenarios['decay-end-writes-60-s-only'] = decay.after.ampEnvelope.decaySec === 60
    && only(decay.before, decay.after, { ampEnvelope: { ...decay.before.ampEnvelope, decaySec: 60 } }) && decay.writes === 1

  const sustain = await press('Sustain', 'Home')
  scenarios['sustain-home-writes-0-only'] = sustain.after.ampEnvelope.sustain === 0
    && only(sustain.before, sustain.after, { ampEnvelope: { ...sustain.before.ampEnvelope, sustain: 0 } }) && sustain.writes === 1

  const button = (name: string) => {
    const element = host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)

    if (!element) throw new Error(`The panel has no button named "${name}".`)

    return element
  }

  const toggle = async (name: string, field: keyof GranularParams) => {
    const writesBefore = writes.length
    const before = current[field]
    button(name).click()
    await settle()

    return writes.length === writesBefore + 1 && Object.keys(writes[writes.length - 1] ?? {}).join() === field && current[field] === !before
  }

  scenarios['scan-button-writes-scan-only'] = await toggle('Scan', 'scan')
  scenarios['scan-loop-button-writes-scanLoop-only'] = await toggle('Scan loop', 'scanLoop')
  scenarios['freeze-button-writes-freeze-only'] = await toggle('Freeze', 'freeze')

  // Hi-Quality lives in the device title bar (the HQ button), starts on, and one click writes it off, alone. The old checkbox is gone.
  const quality = host.querySelector<HTMLButtonElement>('button[aria-label^="Hi-Quality"]')
  const writesBeforeQuality = writes.length
  const qualityStartedOn = quality?.getAttribute('aria-pressed') === 'true'
  const firstKnobTop = host.querySelector<HTMLElement>('[role="slider"]')?.getBoundingClientRect().top ?? 0
  const qualityAboveKnobs = (quality?.getBoundingClientRect().bottom ?? Infinity) <= firstKnobTop
  quality?.click()
  await settle()
  scenarios['hi-quality-hq-button-in-title-bar-starts-on-and-writes-it-alone'] = qualityStartedOn && qualityAboveKnobs && current.hiQuality === false
    && writes.length === writesBeforeQuality + 1 && Object.keys(writes[writes.length - 1] ?? {}).join() === 'hiQuality'
    && quality?.getAttribute('aria-pressed') === 'false'
  scenarios['hi-quality-checkbox-and-window-select-are-gone'] = host.querySelector('input[type="checkbox"]') === null && host.querySelector('select') === null

  // The knobs show the values the params hold.
  scenarios['knobs-show-the-written-values'] = knob('Volume').getAttribute('aria-valuenow') === '12'
    && knob('Key').getAttribute('aria-valuenow') === '0' && knob('Velocity to volume').getAttribute('aria-valuenow') === '0'

  const sliders = [...host.querySelectorAll<HTMLElement>('[role="slider"]')]
  const hostBox = host.getBoundingClientRect()

  const boxes = sliders.map((slider) => slider.getBoundingClientRect())
  const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5

  scenarios['knobs-stay-inside-the-device-and-do-not-overlap'] = boxes.every((box, index) =>
    box.left >= hostBox.left && box.right <= hostBox.right && box.bottom <= hostBox.bottom && boxes.slice(index + 1).every((other) => !overlap(box, other)))

  scenarios['no-label-is-clipped'] = [...host.querySelectorAll<HTMLElement>('div.text-xs')].every((label) => label.scrollWidth <= label.clientWidth + 1)

  publishScenarios(scenarios)
}

void run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error?.stack ?? error) }) })
