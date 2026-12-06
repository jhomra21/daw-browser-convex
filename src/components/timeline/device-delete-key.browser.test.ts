import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('Delete removes the selected device, and leaves text fields, knobs, clips and tracks alone', async () => {
  const { results } = await runServedBrowserFixture(new URL('./device-delete-key.browser-runtime.tsx', import.meta.url), { styled: true, viewport: { width: 1280, height: 900 } })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(12)
}, 240_000)
