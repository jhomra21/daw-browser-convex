import { expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const artifact = new URL('../../acceptance-reports/output-meters/output-meters-play-pause.json', import.meta.url)

test('the track and master meters move above zero while eight tracks play through the portable worklet and WASM core, and rest at zero on pause and dispose', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./output-meters.browser-runtime.ts', import.meta.url))

  await mkdir(new URL('./', artifact), { recursive: true })
  await writeFile(artifact, JSON.stringify({
    change: 'eight Synth tracks played through the portable worklet and WASM core: the track and master level subscriptions while playing, after a pause, after a restart and after the session is disposed',
    results,
    measurements: data,
  }, null, 2) + '\n')

  expect(Object.entries(results).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
}, 120_000)
