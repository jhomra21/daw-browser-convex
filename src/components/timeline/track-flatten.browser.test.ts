import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const directory = new URL('../../../acceptance-reports/track-freeze-flatten/', import.meta.url)

test('Flatten Track runs from the track menu behind a confirmation, flattens a frozen track, and undo brings it back', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./track-flatten.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 900 },
    shots: { selector: 'body', directory: directory.pathname, sections: ['menu-unfrozen', 'menu-frozen', 'edit-menu', 'confirm', 'flattened'] },
  })

  await mkdir(directory, { recursive: true })
  await writeFile(new URL('track-flatten-browser.json', directory), `${JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(data), results }, null, 2)}\n`)

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
}, 360_000)
