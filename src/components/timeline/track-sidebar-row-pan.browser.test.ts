import { expect, test } from 'bun:test'

import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('the track header shows a pan knob only while View > Mixer is on, and a track locked by another user cannot be panned', async () => {
  const results = await runBrowserFixture(new URL('./track-sidebar-row-pan.browser-runtime.tsx', import.meta.url), { styled: true })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(9)
}, 120_000)
