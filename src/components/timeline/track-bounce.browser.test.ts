import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const directory = new URL('../../../acceptance-reports/track-freeze-bounce/', import.meta.url)

test('Bounce Track in Place runs from the track and Edit menus, shows progress, never shows a frozen state, and undo and redo replay it', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./track-bounce.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 900 },
    shots: { selector: 'body', directory: directory.pathname, sections: ['menu', 'refusal', 'edit-menu', 'progress', 'bounced'] },
  })

  await mkdir(directory, { recursive: true })
  await writeFile(new URL('track-bounce-browser.json', directory), `${JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(data), results }, null, 2)}\n`)

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
}, 480_000)
