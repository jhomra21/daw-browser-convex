import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('every thin meter of a five-device chain reads a level, the last one too', async () => {
  const { results } = await runServedBrowserFixture(new URL('./device-meter-chain.browser-runtime.tsx', import.meta.url), { styled: true, viewport: { width: 1600, height: 1000 } })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(6)
}, 240_000)
