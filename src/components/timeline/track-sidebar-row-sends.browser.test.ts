import { expect, test } from 'bun:test'

import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('a track header shows one send field per return in dB, resets and types like the volume slider, and is disabled while locked', async () => {
  const results = await runBrowserFixture(new URL('./track-sidebar-row-sends.browser-runtime.tsx', import.meta.url), { styled: true })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(20)
}, 120_000)
