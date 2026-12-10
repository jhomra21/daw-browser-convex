import { expect, test } from 'bun:test'

import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('the pan field shows Live-style text, resets on double-click, previews each tick and commits once, and a disabled one does nothing', async () => {
  const results = await runBrowserFixture(new URL('./mixer-pan-knob.browser-runtime.tsx', import.meta.url), { styled: true })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(22)
}, 120_000)
