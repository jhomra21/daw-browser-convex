import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const artifact = new URL('../../../acceptance-reports/device-visuals/device-visuals.json', import.meta.url)
const screenshots = new URL('../../../acceptance-reports/device-visuals/', import.meta.url).pathname

// Ways the device visuals could fail, written before the code:
// - meters that never move: the subscription is not made, or the painter never wakes, or the transform it writes is not the level;
// - meters for the wrong track after a switch: the old track's frames keep painting, or a meter reads another track's stage;
// - a stale meter after the panel closes: the last frame stays on screen because the loop slept before the level fell;
// - gain reduction stuck at its last value after stop: the last frame is held when the engine sends no more;
// - a pad that stays lit: the flash never decays, or a note-on is replayed on every paint;
// - a playhead that does not return: the line stays when the voice ends or when the panel switches;
// - no meters for a chain with a VST3 stage: a stage the host renders itself has instanceId 0, so it is found by order;
// - a chain with no devices: meters render with nothing to read, or the painter throws;
// - many devices (16, the core's maximum): a meter reads the wrong stage, or a stage is missed;
// - a subscription leak: a track switch, a close or an unmount leaves a listener behind, so the core measures a track nobody sees.
// The page mounts the real device components (Gate, Compressor, Limiter, Synth, Drum Rack, Sampler and their chain meters) over the
// production portable controller (worklet and WASM core), subscribed the way the device panel subscribes. The panel's own wiring
// (EffectsPanel and the controller) is not mounted: it needs the whole project controller, so the page drives the same
// createDeviceSignal the panel creates. A VST3 stage cannot render in a browser, so that case replays recorded frames through the
// same subscription API.
test('the device chain shows live meters, gain reduction and instrument activity from the device tap, and lets go of it', async () => {
  await mkdir(screenshots, { recursive: true })

  const { results, data } = await runServedBrowserFixture(new URL('./device-visuals.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 2000, height: 700 },
    interact: async (browser) => {
      const shoot = async (scene: string, shots: Record<string, string>) => {
        await browser('eval', `window.__fixtureShow(${JSON.stringify(scene)})`)
        await browser('wait', '--fn', `window.__browserFixtureShown === ${JSON.stringify(scene)}`)

        for (const [name, selector] of Object.entries(shots)) await browser('screenshot', selector, `${screenshots}${name}.png`)
      }

      const pageError = await browser('eval', 'window.__browserFixtureError ?? ""')

      if (pageError.replaceAll('"', '').trim()) throw new Error(pageError)

      await shoot('chain', { 'chain-meters-playing': '#chain', 'gate-gain-reduction': '#gate-device', 'limiter-gain-reduction': '#limiter-device' })
      await shoot('drums', { 'drum-rack-lit-pad': '#drums-device' })
      await shoot('sampler', { 'sampler-playhead': '#sampler-device' })
      await shoot('synth', { 'synth-voice-lamp': '#synth-device' })
    },
  })

  await mkdir(new URL('./', artifact), { recursive: true })
  await writeFile(artifact, JSON.stringify({
    change: 'device meters between devices, gain-reduction bars, pad flash, sampler playhead and voice lamp over the portable engine',
    results,
    measurements: data,
  }, null, 2) + '\n')

  expect(Object.entries(results).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
}, 240_000)
