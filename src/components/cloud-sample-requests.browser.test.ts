import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('opening a cloud project and pressing Play downloads each shared sample URL once', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./cloud-sample-requests.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 900 },
  })

  console.log(JSON.stringify(data))
  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
}, 240_000)
