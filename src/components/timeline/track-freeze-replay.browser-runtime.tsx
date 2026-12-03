// Page side of the frozen-track replay E2E (driver: track-freeze-replay.browser.test.ts).
//
// How a play after the prepared backends were disposed could fail
// - the portable controller's stretch repository is closed with its session   -> a fault "Prepared Stretch artifact repository is disposed." and silence
// - the same at the rendered tempo, where no stretch is prepared               -> control: plays either way
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject } from '~/lib/local-project-db'
import { setLocalExternalProcessor } from '~/lib/external-plugins'
import { rate, renderedBpm, bodySec, tailSec, freezeWav, measure, vst3, freezeOf, keysTrack, playScenario } from '~/components/timeline/track-freeze-rig'

const run = async () => {
  const results: Record<string, boolean> = {}

  try {
    const project = await createLocalProject('Track freeze replay')
    const freezeAsset = await createLocalAsset({ projectId: project.id, file: freezeWav(), metadata: { sourceKind: 'freeze', durationSec: bodySec + tailSec, sampleRate: rate, channelCount: 2 } })
    await setLocalExternalProcessor(project.id, vst3('keys', crypto.randomUUID()))
    const tracks = () => [keysTrack('keys', freezeOf('keys', freezeAsset.id))]

    for (const bpm of [renderedBpm, 108, 132]) {
      const replay = await playScenario({ projectId: project.id, tracks, bpm: () => bpm, disposeBeforePlay: true })
      results[`${bpm}-bpm-plays-after-the-prepared-backends-were-disposed`] = replay.faults.length === 0 && measure(replay.pcm).peak > 0.2
    }

    Object.defineProperty(window, '__browserFixtureResults', { value: results, configurable: true })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
