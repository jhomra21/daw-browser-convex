// A history notice is announced through one polite live region and goes away on its own:
// - no live region before the first message (the first message is not announced) -> the region is mounted empty
// - the region stays as the message ages, or two messages stack                  -> only the latest text, then empty
import { expect, test } from 'bun:test'

import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('a notice is announced through role=status and disappears', async () => {
  const results = await runBrowserFixture(new URL('./TimelineNotice.browser-runtime.tsx', import.meta.url), { styled: true })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(4)
}, 60_000)
