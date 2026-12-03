import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('a mapped controller follows, overrides and saves its parameter once through the real overlay hook and MIDI provider', async () => {
  const { results } = await runServedBrowserFixture(new URL('./mapped-move.browser-runtime.tsx', import.meta.url))

  expect(Object.keys(results)).toHaveLength(5)
  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
}, 240_000)
