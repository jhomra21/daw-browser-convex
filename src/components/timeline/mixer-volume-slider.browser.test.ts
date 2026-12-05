import { expect, test } from 'bun:test'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('mixer volume slider supports typed dB entry with clamping and discard', async () => {
  const results = await runBrowserFixture(new URL('./mixer-volume-slider.browser-runtime.tsx', import.meta.url), { styled: true })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(4)
}, 120_000)
