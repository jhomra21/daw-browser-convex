import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

// Real Chromium: the length and timing the importer stores must be what decodeAudioData and the page decoder yield.
test('imported MP3, FLAC and Ogg keep one length and one timeline position across every decoder', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./audio-import-length.browser-runtime.ts', import.meta.url))
  expect(Object.keys(results)).toHaveLength(35)
  expect({ failed: Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name), data }).toMatchObject({ failed: [] })
}, 180_000)
