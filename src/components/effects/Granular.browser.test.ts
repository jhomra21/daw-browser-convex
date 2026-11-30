import { mkdir } from 'node:fs/promises'
import { expect, test } from 'bun:test'

import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const artifacts = new URL('../../../acceptance-reports/instruments-research-2026-11-27/granular-panel/', import.meta.url).pathname

// Ways the Granular panel's new knobs could fail, each answered by a scenario in the fixture:
// - a knob writes another knob's param, or the envelope's other stages (Attack and Release share one object);
// - a knob writes more than once for one gesture, or lands short of its limit;
// - the panel shows a value other than the one the params hold;
// - the row overflows the device, knobs overlap, or a label is clipped.
test('the Granular panel writes Volume, Attack, Release, Key, Vel>Vol, Jitter and Scan controls and fits the device', async () => {
  await mkdir(artifacts, { recursive: true })

  const results = await runBrowserFixture(new URL('./Granular.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 800, height: 400 },
    screenshots: { [`${artifacts}granular-panel.png`]: '#granular-host' },
  })

  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
  expect(Object.keys(results).length).toBe(12)
}, 180_000)
