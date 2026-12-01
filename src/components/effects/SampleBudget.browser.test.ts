import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'
import { browserEvidencePath } from '~/test-support/browser-evidence-path'

const data = z.object({
  budgetBytes: z.number(), trackABytes: z.number(), trackBBytes: z.number(), soundThreshold: z.number(),
  bError: z.string().nullable(), padError: z.string().nullable(), peakBefore: z.number(), peakAfterB: z.number(), faults: z.array(z.string()),
})

const outputDirectory = `${browserEvidencePath('acceptance-reports/instruments-research-2026-11-27/sample-budget-e2e')}/`

test('a sample that does not fit the browser budget fails on its own device and never takes memory from a sample in use', async () => {
  const { results, data: published } = await runServedBrowserFixture(new URL('./SampleBudget.browser-runtime.tsx', import.meta.url), {
    styled: true,
    shots: { selector: '#pane-b', directory: outputDirectory, sections: ['sampler-error'] },
  })

  const measured = data.parse(published)
  await mkdir(outputDirectory, { recursive: true })

  await writeFile(`${outputDirectory}/sample-budget.json`, `${JSON.stringify({
    recordedAt: new Date().toISOString(),
    note: 'Peaks are the loudest block of the output tap while track A plays a note on a fresh engine after the step they follow.',
    ...measured,
    results,
  }, null, 2)}\n`)

  await writeFile(`${outputDirectory}/report.md`, [
    '# Sample budget E2E',
    '',
    `Browser aggregate budget: ${measured.budgetBytes} bytes. Chromium, the real sampled instrument session (Sampler and Drum Rack share one budget), the real Sampler and Drum Rack panes, and the real live-note hooks over the portable controller and WASM core. The decoder generates tone pages of the declared length instead of reading a file.`,
    '',
    `Track A holds a 30 s stereo 48 kHz sample (${measured.trackABytes} bytes) and plays it. Track B then gets a 120 s sample (${measured.trackBBytes} bytes), which does not fit beside it.`,
    '',
    `- Sampler pane error: ${measured.bError ?? 'none'}`,
    `- Drum Rack pad pane error: ${measured.padError ?? 'none'}`,
    `- Track A output peak before / after the failed load: ${measured.peakBefore.toFixed(4)} / ${measured.peakAfterB.toFixed(4)} (sound is above ${measured.soundThreshold}); session faults: ${measured.faults.length}`,
    '',
    '![Sampler pane over budget](sampler-error.png)',
    '',
    '| Check | Result |',
    '| --- | --- |',
    ...Object.entries(results).map(([name, passed]) => `| ${name} | ${passed ? 'pass' : 'FAIL'} |`),
    '',
    `Checks: ${Object.values(results).filter(Boolean).length} of ${Object.keys(results).length} passed.`,
    '',
  ].join('\n'))

  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
}, 280_000)
