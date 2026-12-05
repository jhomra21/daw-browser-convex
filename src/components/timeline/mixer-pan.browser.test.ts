import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('View > Mixer shows the pan knob in the track header; one drag saves once and undoes in one step; Pan is a lane', async () => {
  const { results } = await runServedBrowserFixture(new URL('./mixer-pan.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 900 },
  })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(9)
}, 240_000)
