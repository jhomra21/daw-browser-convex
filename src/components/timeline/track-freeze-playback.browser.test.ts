import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const artifact = new URL('../../../acceptance-reports/track-freeze-playback/track-freeze-playback.json', import.meta.url)

test('a frozen track plays from its file, follows the tempo and is a browser track', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./track-freeze-playback.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 1600 },
  })

  await mkdir(new URL('./', artifact), { recursive: true })
  await writeFile(artifact, `${JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(data), results }, null, 2)}\n`)

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
}, 1_200_000)
