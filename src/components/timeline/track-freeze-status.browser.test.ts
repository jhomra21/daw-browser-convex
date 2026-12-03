import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const directory = new URL('../../../acceptance-reports/track-freeze-status/', import.meta.url)

test('a frozen track reads stale and edited live, offers Refreeze, and refuses a MIDI clip visibly', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./track-freeze-status.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 1100 },
    shots: { selector: 'body', directory: new URL('screenshots', directory).pathname, sections: ['stale-and-edited-badges', 'refreeze-menu', 'refusal-message'] },
  })

  await mkdir(directory, { recursive: true })
  await writeFile(new URL('ui-status.json', directory), `${JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(data), results }, null, 2)}\n`)

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
}, 300_000)
