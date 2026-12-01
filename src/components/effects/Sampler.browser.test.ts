import { mkdir } from 'node:fs/promises'
import { expect, test } from 'bun:test'

import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'
import { browserEvidencePath } from '~/test-support/browser-evidence-path'

const artifacts = `${browserEvidencePath('acceptance-reports/instruments-research-2026-11-27/simpler-panel')}/`

// Ways the Simpler panel could fail, each answered by a scenario in the fixture:
// - a marker drag writes the wrong field, writes on every move instead of once, or lands outside the sample or the core's range;
// - Loop end is dragged before Loop start (or Loop start past Loop end), or Start / End cross the loop markers;
// - Fade grows past half the loop (the core refuses it), or a loop marker or Start shrinks the loop below twice the Fade;
// - the Classic / 1-Shot switch leaves a zone the core refuses (Trigger on a loop), or keeps a stale loop or fade;
// - Gate beside Trigger drops the panel out of the 1-Shot view, or Loop on leaves a Trigger loop;
// - a control writes the wrong param, or a param never reaches the compiled session state (Voices, Retrig, Interpolation, filter, either ADSR, the LFO);
// - Transpose and Detune overwrite each other or leave the cents the core accepts;
// - the zone table and the Simpler view disagree after an edit in either;
// - a multi-zone sampler opens in the Simpler view, or the Simpler view edits a zone other than the one it names;
// - controls do not survive project save and load, or a reloaded panel reads differently;
// - a read-only project can still write;
// - the waveform is not painted, or the panel overflows its device or clips a label.
test('the Simpler panel edits one sample through every control, keeps the zone table in step and round-trips through the project', async () => {
  await mkdir(artifacts, { recursive: true })

  const results = await runBrowserFixture(new URL('./Sampler.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 1100, height: 2000 },
    screenshots: {
      [`${artifacts}simpler-classic.png`]: '#classic',
      [`${artifacts}simpler-one-shot.png`]: '#one-shot',
      [`${artifacts}zones.png`]: '#zones',
    },
  })

  expect(Object.entries(results).filter(([, passed]) => !passed)).toEqual([])
  expect(Object.keys(results).length).toBeGreaterThanOrEqual(60)
}, 180_000)
