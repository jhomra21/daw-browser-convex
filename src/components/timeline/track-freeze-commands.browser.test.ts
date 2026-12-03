import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const directory = new URL('../../../acceptance-reports/track-freeze-commands/', import.meta.url)

test('Freeze Track and Unfreeze Track run from the track menu, undo, and say why when they refuse', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./track-freeze-commands.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 900 },
    shots: { selector: 'body', directory: directory.pathname, sections: ['menu', 'refusal', 'refusal-notice', 'frozen', 'progress'] },
  })

  await mkdir(directory, { recursive: true })
  await writeFile(new URL('track-freeze-commands.json', directory), `${JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(data), results }, null, 2)}\n`)

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
}, 360_000)
