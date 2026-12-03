import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('the Sampler and Granular panels learn a CC in Map Mode, follow it live and save the settled value', async () => {
  const { results } = await runServedBrowserFixture(new URL('./mapped-instrument-panel.browser-runtime.tsx', import.meta.url), { styled: true })

  expect(Object.keys(results)).toHaveLength(12)
  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
}, 240_000)
