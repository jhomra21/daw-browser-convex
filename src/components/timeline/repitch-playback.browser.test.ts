import { expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const clicksSchema = z.array(z.number())

const artifact = new URL('../../../acceptance-reports/repitch-playback/repitch-2x-clicks.json', import.meta.url)

// The asset's clicks sit at source frames 24 000, 100 000 and 191 000 of 48 000 Hz; read at 120 / 60 = 2 times the speed they
// are heard at half those frames after the clip starts: 12 000, 50 000 and 95 500, a gap of 38 000 and one of 45 500 frames.
// Played at the asset's own speed the clip would hold the first click only, then end at 2 s.
const EXPECTED_GAPS = [38_000, 45_500]

test('a Re-Pitch clip plays the whole asset at the tempo ratio through the portable core, each click at its source frame over the ratio', async () => {
  const outcome: Record<string, boolean> = {}
  let clicks: number[] = []

  await runBrowserFixture(new URL('./repitch-playback.browser-runtime.tsx', import.meta.url), {
    styled: true,
    served: true,
    viewport: { width: 1400, height: 1000 },
    interact: async (browser) => {
      const playhead = async () => Number(JSON.parse(await browser('eval', 'JSON.stringify(Number(document.querySelector(\'[aria-label="Playhead position"]\')?.getAttribute(\'aria-valuenow\') ?? 0))')))
      await browser('press', 'Space')

      // The driver waits for the transport to pass the end of the clip; the product code under test never polls.
      for (let attempt = 0; attempt < 200 && await playhead() < 3; attempt++) await Bun.sleep(50)
      clicks = clicksSchema.parse(JSON.parse(JSON.parse(await browser('eval', 'JSON.stringify(window.__repitchFixture.clicks())'))))

      Object.assign(outcome, {
        'all-three-clicks-are-heard-once': clicks.length === EXPECTED_GAPS.length + 1,
        'the-clicks-are-heard-at-source-frame-over-the-ratio': clicks.length === EXPECTED_GAPS.length + 1 && clicks.slice(1).every((frame, index) => frame - (clicks[index] ?? Number.NaN) === EXPECTED_GAPS[index]),
      })
      await browser('eval', `window.__browserFixtureResults = ${JSON.stringify(outcome)}`)
    },
  })

  await mkdir(new URL('./', artifact), { recursive: true })
  await writeFile(artifact, JSON.stringify({ change: 'a 4 s asset with clicks at source frames 24000, 100000 and 191000, warped Re-Pitch from 60 to 120 BPM, played from 0 through the Timeline on the portable browser backend', expectedGaps: EXPECTED_GAPS, results: outcome, clicks }, null, 2) + '\n')

  expect(Object.entries(outcome).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
}, 120_000)
