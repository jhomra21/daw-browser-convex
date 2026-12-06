import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('Delete and Delete device remove an effect or the instrument, and Undo and Redo bring it back in place', async () => {
  const { results } = await runServedBrowserFixture(new URL('./device-delete-undo.browser-runtime.tsx', import.meta.url), { styled: true, viewport: { width: 1280, height: 900 } })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(17)
}, 240_000)
