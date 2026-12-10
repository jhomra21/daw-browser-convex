import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('the thin meters follow a chain that gains, loses and reorders devices while the panel is open and playing', async () => {
  const { results } = await runServedBrowserFixture(new URL('./device-meter-chain-edit.browser-runtime.tsx', import.meta.url), { styled: true, viewport: { width: 1600, height: 1000 } })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(9)
}, 240_000)
