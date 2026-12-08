import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const pageSchema = z.object({
  status: z.string(),
  liveRegion: z.string().nullable(),
  dialogs: z.number(),
  focusMoved: z.boolean(),
  clipSelected: z.boolean(),
  statusPointerEvents: z.string().nullable(),
})

const directory = new URL('../../../acceptance-reports/engine-fault-status/', import.meta.url)

// Play cannot start the engine in this page (the real Timeline, driven through the engine-degrade page). The user reads one plain sentence in the status area, nothing blocks the screen, and a
// click on the timeline still works while it shows.
test('an engine fault shows a quiet status message, no dialog, and the timeline keeps working', async () => {
  const outcome: Record<string, boolean> = {}
  let observed: z.infer<typeof pageSchema> | undefined

  await runBrowserFixture(new URL('./engine-degrade.browser-runtime.tsx', import.meta.url), {
    styled: true,
    served: true,
    viewport: { width: 1400, height: 1000 },
    interact: async (browser) => {
      // The audio engine fails to build its processing node once the page is up: it cannot recover, so the page must say so quietly.
      await browser('eval', "(() => { AudioWorkletNode = function () { throw new Error('The audio worklet could not be created.') } })()")
      await browser('press', 'Space')
      await browser('wait', '--fn', "!!document.querySelector('[role=\"status\"]')?.textContent")
      await browser('click', '[data-timeline-clip-id="plain"]')
      await browser('wait', '--fn', "document.querySelector('[data-timeline-clip-id=\"plain\"]')?.getAttribute('aria-pressed') === 'true'")

      observed = pageSchema.parse(JSON.parse(JSON.parse(await browser('eval', `JSON.stringify((() => {
        const status = document.querySelector('[role="status"]')

        return {
          status: status?.textContent ?? '',
          liveRegion: status?.getAttribute('aria-live') ?? null,
          dialogs: document.querySelectorAll('[role="dialog"], [role="alertdialog"]').length,
          focusMoved: status?.contains(document.activeElement) ?? false,
          clipSelected: document.querySelector('[data-timeline-clip-id="plain"]')?.getAttribute('aria-pressed') === 'true',
          statusPointerEvents: status ? getComputedStyle(status).pointerEvents : null,
        }
      })())`))))

      Object.assign(outcome, {
        'the-status-message-is-one-plain-sentence': observed.status.length > 0 && !/[_]|clip-/.test(observed.status),
        'the-status-message-is-a-polite-live-region': observed.liveRegion === 'polite',
        'no-dialog-appears': observed.dialogs === 0,
        'the-status-message-does-not-take-focus': !observed.focusMoved,
        'the-status-message-does-not-block-clicks': observed.statusPointerEvents === 'none',
        'a-click-on-the-timeline-still-selects-the-clip': observed.clipSelected,
      })
      await browser('eval', `window.__browserFixtureResults = ${JSON.stringify(outcome)}`)
    },
  })

  await mkdir(directory, { recursive: true })
  await writeFile(new URL('engine-fault-status.json', directory), `${JSON.stringify({ observed, results: outcome }, null, 2)}\n`)
  expect(Object.entries(outcome).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
}, 300_000)
