import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

// minimumTracks: the whole tracks that must remain visible above the open bottom panel.
const sizes = [
  { width: 1024, height: 700, minimumTracks: 3 },
  { width: 1280, height: 800, minimumTracks: 3 },
  { width: 800, height: 600, minimumTracks: 2 },
]

const checks = [
  'the asset list ends above the Room Chat button',
  'the bottom panel keeps its resize handle',
  'the bottom panel leaves the tracks visible',
  'the bottom panel takes at most half the window',
  'the chat panel does not cover the bottom panel',
  'the chat panel does not overlap the transport row',
  'the chat panel is tall enough to type in',
  'the chat panel stays inside the window',
  'Play stays clickable with the chat open',
]

test('the chat, the bottom panel and the asset list leave the transport usable at common laptop window sizes', async () => {
  const { results } = await runServedBrowserFixture(new URL('./small-window-layout.browser-runtime.tsx', import.meta.url), {
    styled: true,
    interact: async (browser) => {
      for (const { width, height, minimumTracks } of sizes) {
        await browser('set', 'viewport', String(width), String(height))
        await browser('eval', 'void window.__mountLayout(' + JSON.stringify(width + 'x' + height) + ', ' + minimumTracks + ')')
        await browser('wait', '--fn', 'window.__browserFixtureMeasured === ' + JSON.stringify(width + 'x' + height) + ' || !!window.__browserFixtureError')
      }
    },
  })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results).sort()).toEqual(sizes.flatMap(({ width, height }) => checks.map((check) => width + 'x' + height + ': ' + check)).sort())
}, 240_000)
