import { expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const measurementSchema = z.object({
  firstAudibleSec: z.number().nullable(),
  seconds: z.array(z.object({ loudest: z.number(), silentBlocks: z.number() })),
})

const ARTIFACT = new URL('../../../acceptance-reports/portable-long-clip-refresh/long-clip-45s.json', import.meta.url)

// Playback runs in real time: the 30 s window ends 30 s in, the refresh extends it at 25 s, and the rest of the 45 s clip is
// measured up to the 38th second.
const MEASURED_SECONDS = 38

test('a 45 s audio clip keeps sounding, without a gap or doubling, past the first 30 s schedule window of portable playback', async () => {
  const outcome: Record<string, boolean> = {}
  let measurement: z.infer<typeof measurementSchema> | undefined

  await runBrowserFixture(new URL('./portable-long-clip-refresh.browser-runtime.tsx', import.meta.url), {
    styled: true,
    served: true,
    viewport: { width: 1400, height: 1000 },
    interact: async (browser) => {
      const playhead = async () => Number(JSON.parse(await browser('eval', 'JSON.stringify(Number(document.querySelector(\'[aria-label="Playhead position"]\')?.getAttribute(\'aria-valuenow\') ?? 0))')))
      await browser('press', 'Space')

      // The driver waits for the transport to reach the end of the measured span; the product code under test never polls.
      for (let attempt = 0; attempt < 1_000 && await playhead() < MEASURED_SECONDS + 1; attempt++) await Bun.sleep(100)
      measurement = measurementSchema.parse(JSON.parse(JSON.parse(await browser('eval', 'JSON.stringify(window.__longClipFixture.measure())'))))
      const seconds = measurement.seconds.slice(0, MEASURED_SECONDS)
      const reference = Math.max(...seconds.slice(1, 5).map((entry) => entry.loudest))

      Object.assign(outcome, {
        'the-clip-is-audible': measurement.firstAudibleSec !== null && reference > 0.1,
        'the-measured-span-is-complete': seconds.length === MEASURED_SECONDS,
        // The first block of a second may straddle the start of the audio; the rest of the span has no silent block.
        'no-silent-block-from-the-second-second-to-the-end': seconds.slice(1).every((entry) => entry.silentBlocks === 0),
        'the-clip-sounds-past-the-first-window-end': seconds.slice(31).every((entry) => entry.loudest > 0.9 * reference),
        'no-second-doubles-the-clip': seconds.every((entry) => entry.loudest < 1.05 * reference),
      })
      await browser('eval', `window.__browserFixtureResults = ${JSON.stringify(outcome)}`)
    },
  })

  if (measurement) {
    await mkdir(new URL('./', ARTIFACT), { recursive: true })
    await writeFile(ARTIFACT, JSON.stringify({ change: 'a 45 s sine clip played from 0 through the Timeline on the portable browser backend, output measured per 128-frame block', measuredSeconds: MEASURED_SECONDS, results: outcome, measurement }, null, 2) + '\n')
  }

  expect(Object.entries(outcome).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
}, 300_000)
