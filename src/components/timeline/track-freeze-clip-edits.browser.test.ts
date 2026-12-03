import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const reports = new URL('../../../acceptance-reports/track-freeze-clip-edits/', import.meta.url)

test('clip edits on a frozen track play the expected file windows and the UI refuses what has none', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./track-freeze-clip-edits.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 900 },
    shots: { selector: 'html', directory: reports.pathname, sections: ['frozen-track-header', 'frozen-lane-with-tail', 'locked-device-panel', 'foreign-paste-refusal'] },
  })

  await mkdir(reports, { recursive: true })
  await writeFile(new URL('track-freeze-clip-edits.json', reports), `${JSON.stringify({ ...z.record(z.string(), z.unknown()).parse(data), results }, null, 2)}\n`)

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
}, 400_000)
