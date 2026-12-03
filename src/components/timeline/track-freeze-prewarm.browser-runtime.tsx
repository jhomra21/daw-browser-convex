// Page side of the frozen stretch pre-warm E2E (driver: track-freeze-prewarm.browser.test.ts).
//
// - play after a tempo change waits for the stretch of the frozen audio          -> prepared ahead in the background: play starts in the normal budget (60 s and 180 s tracks)
// - play pressed while the stretch is still preparing starts a second preparation or drops the track -> it joins the running one, waits for what is left and sounds (60 s track, play 2 s in; no render at play)
// - the pre-warm is not what makes it fast                                       -> the same play without it waits for the whole stretch (the "before" numbers)
// - the 180 s track starts slower than the normal budget after pre-warm            -> its start is within 1 s of the unfrozen start (it is about 0.2 s)
import { createRoot, createSignal, flush } from 'solid-js'
import type { JsonValue } from '@daw-browser/shared'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject } from '~/lib/local-project-db'
import { createFrozenStretchPrewarm } from '~/lib/freeze/frozen-stretch-prewarm'
import { createAudioPcmSourceResolver } from '~/lib/audio-pcm-source-resolver'
import { rate, renderedBpm, sleep, freezeWav, measure, freezeOf, keysTrack, playScenario } from '~/components/timeline/track-freeze-rig'

// Tempo change, then play: the stretch of a frozen track is prepared ahead of play, so play does not wait for it.
// Slack over the normal start. A 180 s track measured 0.12-0.22 s after pre-warm, so this leaves five times the headroom. It was
// 0.9-1.2 s while each session built its own source resolver and verified the 69 MB file again; the app shares one per project.
const LONG_START_MARGIN_MS = 1_000

const prewarmPhase = async (projectId: string, baselineStartMs: number, results: Record<string, boolean>, data: Record<string, JsonValue>) => {
  const resolver = createAudioPcmSourceResolver({ projectId: () => projectId })
  const report: Record<string, JsonValue> = {}

  // Tempos no earlier run used, so no stretch of theirs is in the cache. Only the 60 s track also measures the wait without pre-warm
  // and a play pressed 2 s into the preparation.
  for (const { audioSec, ready, inFlight, measureWithout } of [{ audioSec: 60, ready: 102, inFlight: 138, measureWithout: true }, { audioSec: 180, ready: 105, inFlight: 135, measureWithout: false }]) {
    const body = audioSec - 5
    const asset = await createLocalAsset({ projectId, file: freezeWav(body, 5), metadata: { sourceKind: 'freeze', durationSec: audioSec, sampleRate: rate, channelCount: 2 } })
    const tracks = () => [keysTrack('keys', freezeOf('keys', asset.id, renderedBpm, body, 5), {}, body)]
    const [tempo, setTempo] = createSignal(renderedBpm)
    let dispose: () => void = () => undefined

    const prewarm = createRoot((root) => {
      dispose = root

      return createFrozenStretchPrewarm({ tracks, bpm: tempo, resolveSource: resolver })
    })

    const entry: Record<string, JsonValue> = {}

    if (measureWithout) {
      const without = await playScenario({ projectId, tracks, bpm: () => 95, captureSec: 0.6 })
      entry.startMsWithoutPrewarm = Math.round(without.startMs)
    }

    setTempo(ready)
    flush()
    const changedAt = performance.now()
    await prewarm.settled()
    entry.prepareInBackgroundMs = Math.round(performance.now() - changedAt)
    const afterReady = await playScenario({ projectId, tracks, bpm: tempo, captureSec: 2, prewarm, resolver })
    entry.startMsAfterPrewarm = Math.round(afterReady.startMs)
    entry.peakAfterPrewarm = measure(afterReady.pcm).peak
    entry.faultsAfterPrewarm = afterReady.faults
    entry.rendersAtPlayAfterPrewarm = afterReady.renders
    results[`${audioSec}s-prewarmed-track-starts-in-the-normal-budget`] = afterReady.startMs <= baselineStartMs + LONG_START_MARGIN_MS && afterReady.faults.length === 0
    results[`${audioSec}s-prewarmed-track-sounds-at-the-new-tempo`] = measure(afterReady.pcm).peak > 0.2

    if (measureWithout) {
      setTempo(inFlight)
      flush()
      const pressedAt = performance.now() + 2_000
      let preparedAt = 0
      void prewarm.settled().then(() => { preparedAt = performance.now() })
      await sleep(2_000)
      const joined = await playScenario({ projectId, tracks, bpm: tempo, captureSec: 2, prewarm, resolver })
      entry.playPressedMsIntoPreparation = 2_000
      entry.startMsWhenJoiningPreparation = Math.round(joined.startMs)
      entry.preparationFinishedMsAfterPress = Math.round(preparedAt - pressedAt)
      entry.sessionStartedMsAfterPreparationFinished = Math.round(joined.startedAt - preparedAt)
      entry.peakWhenJoiningPreparation = measure(joined.pcm).peak
      entry.rendersAtPlayWhenJoining = joined.renders
      entry.faultsWhenJoiningPreparation = joined.faults
      // The wait is what is left of the preparation, not a second one: the session starts within the normal margin of the preparation finishing.
      results['60s-play-during-preparation-waits-for-the-remaining-preparation'] = joined.startMs > 1_000 && joined.startedAt - preparedAt < LONG_START_MARGIN_MS
      results['60s-play-during-preparation-is-audible'] = measure(joined.pcm).peak > 0.2 && joined.faults.length === 0
      results['60s-play-during-preparation-starts-no-second-preparation'] = joined.renders === 0
      await prewarm.settled()
    }

    report[String(audioSec)] = entry
    dispose()
  }

  data.prewarm = { baselineStartMs: Math.round(baselineStartMs), perLength: report }
}

const run = async () => {
  const results: Record<string, boolean> = {}
  const data: Record<string, JsonValue> = {}

  try {
    const project = await createLocalProject('Frozen stretch prewarm')
    const asset = await createLocalAsset({ projectId: project.id, file: freezeWav(3, 1), metadata: { sourceKind: 'freeze', durationSec: 4, sampleRate: rate, channelCount: 2 } })
    const baseline = await playScenario({ projectId: project.id, tracks: () => [keysTrack('keys', freezeOf('keys', asset.id, renderedBpm, 3, 1), {}, 3)], bpm: () => renderedBpm, captureSec: 0.5 })

    await prewarmPhase(project.id, baseline.startMs, results, data)
    data.recordedAt = new Date().toISOString()
    data.sampleRate = rate
    data.renderedBpm = renderedBpm
    Object.defineProperty(window, '__browserFixtureData', { value: data, configurable: true })
    Object.defineProperty(window, '__browserFixtureResults', { value: results, configurable: true })
  } catch (error) {
    Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) })
  }
}

void run()
