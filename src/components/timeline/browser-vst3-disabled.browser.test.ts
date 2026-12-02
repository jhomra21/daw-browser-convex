// How "VST3 tracks are disabled in the browser" could fail, and the fixture scenario that catches each:
// - an effect-insert track keeps playing dry in the browser                 -> the browser compile leaves out the Fx track
// - an instrument track keeps playing (or a default synth plays in its place) -> the browser compile leaves out the Keys track
// - a group that lost its plug-in passes its children's audio to the master dry -> Child is left out of the compile with Bus
// - a bypassed VST3 disables its track, which plays dry on desktop too       -> Bypassed stays in the compile, unlabelled
// - a track silenced because it routes into a disabled group gives no reason -> Child says why and is dimmed
// - the label or tooltip text drifts, or the header is not dimmed            -> label, title and dimming asserted per track
// - a VST3 inserted during the session is not picked up (stale processor read) -> Plain flips live, in the header and the next compile
// - the desktop session loses tracks                                         -> the non-browser compile keeps all six
// - the view-local state is written to the project (mute flag, track rows)   -> the stored track rows are identical after the session
// - sends/sidechains still reference a removed track                         -> not exercised here: no sidechain route is seeded
import { mkdir } from 'node:fs/promises'
import { expect, test } from 'bun:test'

import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const artifacts = '/tmp/browser-vst-e2e'

test('a browser session disables the tracks that use a VST3 plug-in and says why', async () => {
  await mkdir(artifacts, { recursive: true })

  const { results } = await runServedBrowserFixture(new URL('./browser-vst3-disabled.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1280, height: 1600 },
    shots: { selector: 'body', directory: artifacts, sections: ['track-headers'] },
  })

  expect(Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name)).toEqual([])
  expect(Object.keys(results)).toHaveLength(12)
}, 120_000)
