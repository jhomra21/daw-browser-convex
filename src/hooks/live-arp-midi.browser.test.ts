import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('the live arpeggiator hands each backend its own clock and cancels the notes it has not started', async () => {
  const { results } = await runServedBrowserFixture(new URL('./live-arp-midi.browser-runtime.tsx', import.meta.url))

  expect(Object.keys(results)).toHaveLength(1)
  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
}, 240_000)
