import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

// Set CLIP_APPEARANCE_SHOTS to a directory to also save the gallery and per-clip close-ups as PNGs.
const shotDirectory = process.env.CLIP_APPEARANCE_SHOTS

test('clips paint an opaque body with a header strip, shaded fades and washed-out muted state', async () => {
  const sections = [
    'fades-green', 'fades-yellow', 'pad-both', 'pad-dark', 'midi-dense', 'midi-dense-orange', 'midi-sparse-yellow', 'midi-sparse-purple',
    'color-red', 'color-pink', 'color-grey', 'muted-audio', 'muted-midi', 'narrow-1', 'narrow-2', 'narrow-3',
    'midi-one-note', 'midi-two-pitches', 'group-overview',
  ]

  const { results } = await runServedBrowserFixture(new URL('./clip-appearance.browser-runtime.tsx', import.meta.url), {
    styled: true,
    // Tall enough that all seven lanes show without scrolling.
    viewport: { width: 1600, height: 1500 },
    screenshot: shotDirectory ? `${shotDirectory}/gallery.png` : undefined,
    shots: shotDirectory ? { selector: '[data-gallery-shot]', directory: shotDirectory, sections } : undefined,
  })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results).sort()).toEqual([
    'every-clip-body-is-opaque',
    'fade-shading-shows-without-hover',
    'group-overview-segments-are-opaque',
    'header-strip-differs-from-the-body',
    'muted-track-clip-is-washed-out',
    'selected-clip-body-differs',
  ])
}, 240_000)
