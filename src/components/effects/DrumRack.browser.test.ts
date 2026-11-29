import { mkdir } from 'node:fs/promises'
import { expect, test } from 'bun:test'

import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

const artifacts = '/tmp/drum-rack-e2e'

// Ways the panel could fail, written before the panel: the grid shows 128 pads or fewer than 16; the default window is not notes 36 to 51;
// the grid does not put the highest row on top as Live does; the overview lacks pads, marks the wrong ones as holding samples or does not
// show the window; pressing it moves the window to the wrong row or past notes 112 to 127; the arrow keys do not move it a row;
// selecting a pad outside the window leaves the grid on the old notes, or selecting one inside it moves the window.
test('the Drum Rack panel shows 16 of the 128 pads and the Pad Overview moves the window over them', async () => {
  await mkdir(artifacts, { recursive: true })
  const results = await runBrowserFixture(new URL('./DrumRack.browser-runtime.tsx', import.meta.url), { screenshot: `${artifacts}/drum-rack.png`, styled: true })
  expect(Object.keys(results).sort()).toEqual([
    'arrow-down-moves-the-window-one-row-down',
    'pressing-a-row-puts-the-window-start-on-that-row',
    'pressing-the-bottom-row-moves-the-window-to-notes-0-to-15',
    'pressing-the-top-row-stops-the-window-at-notes-112-to-127',
    'selecting-a-pad-inside-the-window-leaves-it-where-it-is',
    'selecting-a-pad-outside-the-window-moves-the-window-to-it',
    'the-default-window-is-notes-36-to-51',
    'the-grid-puts-the-highest-row-on-top',
    'the-grid-shows-16-pads',
    'the-overview-highlights-the-4-rows-of-the-window',
    'the-overview-lists-all-128-pads',
    'the-overview-marks-the-pads-that-hold-samples',
  ].sort())
  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
}, 90_000)
