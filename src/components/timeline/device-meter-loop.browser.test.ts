import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('the chain meters keep their level across loop wraps', async () => {
  const { results } = await runServedBrowserFixture(new URL('./device-meter-loop.browser-runtime.tsx', import.meta.url), { styled: true, viewport: { width: 1280, height: 900 } })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(3)
}, 240_000)
