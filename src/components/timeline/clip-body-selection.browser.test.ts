import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

test('the clip title bar moves clips and the clip body selects time', async () => {
  const { results } = await runServedBrowserFixture(new URL('./clip-body-selection.browser-runtime.tsx', import.meta.url), { styled: true, viewport: { width: 1600, height: 1000 } })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results).sort()).toEqual([
    'body-click-does-not-move-the-clip',
    'body-click-places-the-insert-marker-at-the-click',
    'body-click-selects-the-clip',
    'body-drag-does-not-move-the-clip',
    'body-drag-replaces-the-clip-selection',
    'body-drag-selects-a-time-range',
    'cmd-e-after-a-body-click-splits-at-the-click',
    'ctrl-drag-from-the-title-duplicates',
    'double-click-on-the-body-opens-the-midi-editor',
    'double-click-on-the-body-opens-the-sample-editor',
    'fade-handle-wins-over-the-body',
    'frozen-clip-is-selectable-from-the-body',
    'multi-selected-title-drag-moves-the-clips-together',
    'resize-handle-wins-over-the-body',
    'resize-handle-wins-over-the-title-bar',
    'right-click-on-the-body-opens-the-clip-menu-and-selects-the-clip',
    'shift-drag-from-the-body-extends-the-range',
    'split-of-a-frozen-clip-is-refused',
    'tiny-clip-is-narrower-than-the-move-threshold',
    'tiny-clip-moves-from-the-body',
    'title-drag-moves-the-clip',
    'touch-body-drag-neither-moves-nor-selects',
    'touch-tap-selects-the-clip',
  ])
}, 240_000)
