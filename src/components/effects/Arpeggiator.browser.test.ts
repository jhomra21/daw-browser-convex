import { mkdir } from 'node:fs/promises'
import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const outputDirectory = new URL('../../../acceptance-reports/instruments-research-2026-11-27/arp-panel/', import.meta.url).pathname

test('the Arpeggiator panel renders its style, rate and transposition controls', async () => {
  await mkdir(outputDirectory, { recursive: true })

  const { results, data } = await runServedBrowserFixture(new URL('./Arpeggiator.browser-runtime.tsx', import.meta.url), {
    styled: true,
    shots: { selector: '#arp-host', directory: outputDirectory, sections: ['default', 'velocity-beat'] },
  })

  expect(data).toBeNull()
  expect(results).toEqual({
    'style chooser is visible': true,
    'style navigation is accessibly named': true,
    'rate selector is visible': true,
    'distance and steps are exposed': true,
    'interval is hidden unless retrigger is Beat': true,
    'velocity controls are hidden unless Velocity is on': true,
  })
})
