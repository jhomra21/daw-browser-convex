// How Stretch at a matching tempo could fail: see stretch-unity-ratio.browser-runtime.tsx.
import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('a warped clip whose source tempo is the project tempo, or one BPM off it, starts playing and makes sound', async () => {
  const { results } = await runServedBrowserFixture(new URL('./stretch-unity-ratio.browser-runtime.tsx', import.meta.url))

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(5)
}, 170_000)
