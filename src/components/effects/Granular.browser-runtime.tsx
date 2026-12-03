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
  host.style.cssText = 'width:704px;height:300px;display:flex'
  document.body.append(host)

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

  const scanBox = [...host.querySelectorAll<HTMLLabelElement>('label')].find((label) => label.textContent?.trim() === 'Scan')?.querySelector('input')
  const writesBeforeScan = writes.length
  scanBox?.click()
  await settle()
  scenarios['scan-checkbox-writes-scan-only'] = current.scan === true && writes.length === writesBeforeScan + 1
    && Object.keys(writes[writes.length - 1] ?? {}).join() === 'scan'

  // Hi-Quality starts on and one click writes it off, alone.
  const qualityBox = [...host.querySelectorAll<HTMLLabelElement>('label')].find((label) => label.textContent?.trim() === 'Hi-Quality')?.querySelector('input')
  const writesBeforeQuality = writes.length
  const qualityStartedOn = qualityBox?.checked === true
  qualityBox?.click()
  await settle()
  scenarios['hi-quality-starts-on-and-checkbox-writes-it-alone'] = qualityStartedOn && current.hiQuality === false && writes.length === writesBeforeQuality + 1
    && Object.keys(writes[writes.length - 1] ?? {}).join() === 'hiQuality'

  // The knobs show the values the params hold.
  scenarios['knobs-show-the-written-values'] = knob('Volume').getAttribute('aria-valuenow') === '12'
    && knob('Key').getAttribute('aria-valuenow') === '0' && knob('Velocity to volume').getAttribute('aria-valuenow') === '0'

  const sliders = [...host.querySelectorAll<HTMLElement>('[role="slider"]')]
  const hostBox = host.getBoundingClientRect()

  scenarios['knobs-stay-inside-the-device-and-do-not-overlap'] = sliders.every((slider, index) => {
    const box = slider.getBoundingClientRect()
    const next = sliders[index + 1]?.getBoundingClientRect()

    return box.left >= hostBox.left && box.right <= hostBox.right && (next === undefined || box.right <= next.left + 0.5)
  })

  scenarios['no-label-is-clipped'] = [...host.querySelectorAll<HTMLElement>('div.text-xs')].every((label) => label.scrollWidth <= label.clientWidth + 1)

  publishScenarios(scenarios)
}

void run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error?.stack ?? error) }) })
