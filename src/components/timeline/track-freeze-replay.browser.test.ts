import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('a frozen track plays at another tempo after the prepared backends were disposed', async () => {
  const { results } = await runServedBrowserFixture(new URL('./track-freeze-replay.browser-runtime.tsx', import.meta.url))

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
}, 120_000)
