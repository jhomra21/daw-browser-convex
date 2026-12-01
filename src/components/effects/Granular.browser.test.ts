import { mkdir } from 'node:fs/promises'
import { expect, test } from 'bun:test'

import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'
import { browserEvidencePath } from '~/test-support/browser-evidence-path'

const artifacts = `${browserEvidencePath('acceptance-reports/instruments-research-2026-11-27/granular-panel')}/`

// Ways the Granular panel's new knobs could fail, each answered by a scenario in the fixture:
// - a knob writes another knob's param, or the envelope's other stages (Attack and Release share one object);
// - a knob writes more than once for one gesture, or lands short of its limit;
// - the panel shows a value other than the one the params hold;
// - Shape, Grain size, Density, Position, Spray, Transpose, Spread or Reverse writes a field other than its own;
// - Hi-Quality is still a checkbox in the body, or the window select is still there;
// - the row overflows the device, knobs overlap, or a label is clipped.
test('the Granular panel has a knob for every continuous control, Shape replaces the window, HQ is in the title bar, and it fits the device', async () => {
  await mkdir(artifacts, { recursive: true })

  const results = await runBrowserFixture(new URL('./Granular.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 800, height: 900 },
    // The default-state panel: a second instance no scenario edits.
    screenshots: { [`${artifacts}granular-panel.png`]: '#granular-default-host' },
  })

  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
  expect(Object.keys(results).length).toBe(27)
}, 180_000)
