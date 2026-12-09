import { expect, test } from 'bun:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { runServedBrowserFixture } from '~/test-support/browser-fixture-test-support'

const artifact = new URL('../../acceptance-reports/device-tap/device-tap-playing-and-live.json', import.meta.url)

test('the device tap reports device levels, gain reduction and instrument activity with the transport playing and with a live note while stopped', async () => {
  const { results, data } = await runServedBrowserFixture(new URL('./device-tap.browser-runtime.ts', import.meta.url))

  await mkdir(new URL('./', artifact), { recursive: true })
  await writeFile(artifact, JSON.stringify({
    change: 'a Synth through a Gate and a Compressor, and a sampled Drum Rack, played through the portable worklet and WASM core: the device chain and activity subscriptions with the transport playing, then with a live note while it is stopped',
    results,
    measurements: data,
  }, null, 2) + '\n')

  expect(Object.entries(results).filter(([, ok]) => !ok).map(([name]) => name)).toEqual([])
}, 120_000)
