import { expect, test } from 'bun:test'
import { z } from 'zod'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const pageSchema = z.object({
  plain: z.number(),
  longer: z.number(),
  other: z.number(),
  badgeOnOther: z.string().nullable(),
  badgeOnPlain: z.boolean(),
  badgeOnLonger: z.boolean(),
  dialogText: z.string().nullable(),
})

// The first audible block is the plain clip's start (0 s). Clips start at 0, 1.5 and 3 s and last one second each.
const MEASURED_SECONDS = 4.4

test('one clip the engine cannot play is marked on the clip while the other clips of the project keep playing, with no error dialog', async () => {
  const outcome: Record<string, boolean> = {}

  await runBrowserFixture(new URL('./engine-degrade.browser-runtime.tsx', import.meta.url), {
    styled: true,
    served: true,
    viewport: { width: 1400, height: 1000 },
    interact: async (browser) => {
      const playhead = async () => Number(JSON.parse(await browser('eval', 'JSON.stringify(Number(document.querySelector(\'[aria-label="Playhead position"]\')?.getAttribute(\'aria-valuenow\') ?? 0))')))
      await browser('press', 'Space')

      // The driver waits for the transport to pass the last clip; the product code under test never polls.
      for (let attempt = 0; attempt < 1_000 && await playhead() < MEASURED_SECONDS; attempt++) await Bun.sleep(100)

      const page = pageSchema.parse(JSON.parse(JSON.parse(await browser('eval', `JSON.stringify((() => {
        const fixture = window.__engineDegradeFixture
        const badge = (id) => document.querySelector('[data-timeline-clip-id="' + id + '"] [data-clip-unplayable]')

        return {
          plain: fixture.loudest(0.05, 0.95),
          longer: fixture.loudest(1.55, 2.45),
          other: fixture.loudest(3.05, 3.95),
          badgeOnOther: badge('other')?.getAttribute('title') ?? null,
          badgeOnPlain: badge('plain') !== null,
          badgeOnLonger: badge('longer') !== null,
          dialogText: document.querySelector('[role="dialog"], [role="alertdialog"]')?.textContent ?? null,
        }
      })())`))))

      Object.assign(outcome, {
        'the-plain-clip-plays': page.plain > 0.1,
        'the-clip-with-a-longer-stored-length-plays-from-the-decoded-file': page.longer > 0.1,
        'the-clip-with-a-foreign-sample-rate-stays-silent': page.other < 0.02,
        'the-silent-clip-is-marked-with-its-reason': page.badgeOnOther !== null && page.badgeOnOther.length > 0,
        'the-playing-clips-are-not-marked': !page.badgeOnPlain && !page.badgeOnLonger,
        'no-error-dialog-appears': page.dialogText === null,
      })
      await browser('eval', `window.__browserFixtureResults = ${JSON.stringify(outcome)}`)
    },
  })

  expect(Object.entries(outcome).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
}, 300_000)
