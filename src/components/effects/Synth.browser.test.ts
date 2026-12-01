import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from 'bun:test'
import { z } from 'zod'

import { compilePortableSynthState } from '@daw-browser/audio-engine/mixer/graph-contract'
import { normalizeTrackInstrumentParams, parseStrictSynthParams, serializeSynthParams, type JsonValue } from '@daw-browser/shared'
import { renderInstrument } from '../../../tools/effects-harness/render-instrument'
import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'
import { browserEvidencePath } from '~/test-support/browser-evidence-path'

const outputDirectory = `${browserEvidencePath('acceptance-reports/instruments-research-2026-11-27/synth-panel')}/`

const data = z.object({
  details: z.record(z.string(), z.string()),
  sections: z.array(z.string()),
  written: z.array(z.object({ name: z.string(), audible: z.boolean(), params: z.json() })),
})

// Ways the panel could fail, written before the panel was opened:
// - a control writes another control's param, or two params at once (every sweep names the exact params and compiled core fields one gesture changes);
// - a knob lands past its limit or short of it (End and Home reach each limit);
// - a control stays live when it should not be (Shape on a sine or an Off oscillator, Thickness and Glide outside Mono, Glide without Legato,
//   Spread outside Stereo, Strength outside Unison, Rate while synced, the LFO knobs while the LFO is off, Mod amount with no destination)
//   or hides when it should show (the shared voice knobs in every mode, Legato in Mono);
// - the Mod tab writes a source or destination the core cannot read (every choice is mapped to the core enum index);
// - a control updates the params but never reaches the portable core's compiled state, or reaches a neighbour's field;
// - a value is lost or clamped on a save and reload (the patch is serialized, parsed, shown again and compiled again);
// - the core faults or goes silent or non-finite on a patch the panel wrote (rendered through the production wasm host);
// - a row overflows the device pane, a knob crowds its neighbour, a tab or drawer scrolls or clips, a label overlaps;
// - a control has no accessible name, or shows no focus indicator when focused;
// - a disabled panel still takes input.
test('the Synth panel writes the right params, reaches the portable core, round-trips and fits the device pane', async () => {
  await mkdir(outputDirectory, { recursive: true })

  const { results, data: published } = await runServedBrowserFixture(new URL('./Synth.browser-runtime.tsx', import.meta.url), {
    styled: true,
    shots: { selector: '#synth-host', directory: outputDirectory, sections: ['oscillators', 'filter', 'voices', 'voices-stereo', 'voices-unison', 'lfo', 'lfo-synced', 'mod', 'global'] },
  })

  const { details, written } = data.parse(published)
  const failed = Object.entries(results).filter(([, passed]) => !passed).map(([name]) => name + ': ' + (details[name] ?? ''))
  expect(Object.keys(results).length).toBeGreaterThan(400)

  // Every patch the panel wrote parses strictly, survives the instrument serializer and plays through the production wasm core.
  const coreFailures: string[] = []
  const rate = 48_000

  for (const { name, audible, params } of written) {
    const parsed = parseStrictSynthParams(params)

    if (parsed === undefined || serializeSynthParams(parsed) !== JSON.stringify(parsed)) { coreFailures.push(name + ': does not serialize back'); continue }

    const instrument = normalizeTrackInstrumentParams({ kind: 'synth', instanceId: 'instrument:e2e', params: JSON.parse(serializeSynthParams(parsed)) satisfies JsonValue })

    if (instrument?.kind !== 'synth' || serializeSynthParams(instrument.params) !== serializeSynthParams(parsed)) { coreFailures.push(name + ': the track instrument changes it'); continue }

    try {
      const output = await renderInstrument({ state: compilePortableSynthState(instrument.params), assets: [] }, rate, { frames: 12_000, notes: [{ frame: 0, pitch: 60, velocity: 1, offFrame: 8_000 }] })
      const peak = Math.max(...output.map((plane) => plane.reduce((top, sample) => Math.max(top, Math.abs(sample)), 0)))

      if (output.some((plane) => plane.some((sample) => !Number.isFinite(sample))) || peak > 20) coreFailures.push(name + ': non-finite or runaway output, peak ' + peak)
      else if (audible && peak < 1e-4) coreFailures.push(name + ': silent, peak ' + peak)
    } catch (error) {
      coreFailures.push(name + ': ' + String(error))
    }
  }

  await writeFile(outputDirectory + 'results.json', JSON.stringify({ scenarios: Object.keys(results).length, failed, coreFailures, patchesRendered: written.length }, null, 2) + '\n')
  expect(coreFailures).toEqual([])
  expect(failed).toEqual([])
}, 600_000)
