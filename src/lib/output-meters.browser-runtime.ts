// Page side of the output meter E2E (driver: output-meters.browser.test.ts). The production portable controller plays eight
// Synth tracks through the real worklet and WASM core and the page subscribes the way the track headers and the master meter
// do: the levels must rise above zero under the track ids the UI uses, and fall back to zero on pause and on dispose.
import { createDefaultSynthParams } from '@daw-browser/shared'
import type { TrackStereoLevels } from '@daw-browser/audio-engine/audio-engine'
import { compileLivePlaybackSnapshot, type LivePlaybackTransport } from '~/lib/live-playback-snapshot'
import { createPortableBrowserPlaybackController } from '~/lib/portable-browser-playback-controller'
import type { RuntimeTrack } from '~/lib/timeline-runtime-types'

const sampleRate = 48_000
const beats = 16
const trackCount = 8

const notes = (pitch: number) => Array.from({ length: beats }, (_, beat) => ({ id: `n${pitch}-${beat}`, beat, length: 0.9, pitch, velocity: 1 }))

const tracks: RuntimeTrack[] = Array.from({ length: trackCount }, (_, index) => ({
  id: `track-${index}`, kind: 'instrument', name: `Synth ${index}`, volume: 1,
  clips: [{
    id: `clip-${index}`, name: 'Notes', color: '#888', startSec: 0, duration: beats / 2, midiOffsetBeats: 0,
    midi: { wave: 'sine', notes: notes(48 + index * 3), cc: [], mappings: [] },
  }],
}))

const run = async () => {
  const context = new AudioContext({ latencyHint: 'interactive', sampleRate })
  await context.resume()

  const compileSnapshot = async (transport: LivePlaybackTransport) => compileLivePlaybackSnapshot({
    revision: 1, bpm: 120, transport, tracks,
    renderState: {
      fx: { masterVolume: 1, masterFxInstances: [], trackFx: Object.fromEntries(tracks.map((track) => [track.id, {
        instances: [], instrument: { kind: 'synth' as const, instanceId: `${track.id}-synth`, params: createDefaultSynthParams() },
      }])) },
      automationEnvelopes: [],
    },
    sidechainRoutes: [],
  })

  const faults: string[] = []
  const controller = createPortableBrowserPlaybackController({ compileSnapshot, getAudioContext: () => context, reportFault: (message) => faults.push(message) })
  const waiters = new Set<() => void>()
  const trackLevels = new Map<string, TrackStereoLevels>()
  let master: TrackStereoLevels = { left: 0, right: 0 }
  let masterUpdates = 0

  // A fixture waits for the page to answer; the product code under test never polls: each wait resolves from a subscription callback.
  const until = (label: string, predicate: () => boolean) => new Promise<void>((resolve, reject) => {
    const check = () => {
      if (!predicate()) return
      waiters.delete(check)
      clearTimeout(timer)
      resolve()
    }

    const timer = setTimeout(() => { waiters.delete(check); reject(new Error(`Timed out waiting for ${label}.`)) }, 15_000)
    waiters.add(check)
    check()
  })

  const stopTracks = controller.subscribeTrackLevels((levels) => {
    for (const [id, level] of levels) trackLevels.set(id, level)

    for (const check of waiters) check()
  })

  const stopMaster = controller.subscribeMasterLevels((levels) => {
    master = levels
    masterUpdates += 1

    for (const check of waiters) check()
  })

  const lit = (level: TrackStereoLevels | undefined) => (level?.left ?? 0) > 0.001 && (level?.right ?? 0) > 0.001
  const transport = (state: LivePlaybackTransport['state']): LivePlaybackTransport => ({ state, playheadSec: 0, loopEnabled: false, loopStartSec: 0, loopEndSec: 0 })
  const ids = tracks.map((track) => track.id)
  const results: Record<string, boolean> = {}

  if (await controller.start(transport('playing')) !== 'started') throw new Error(`The portable controller did not start: ${faults.join(' | ')}`)
  await until('every track and the master above zero', () => ids.every((id) => lit(trackLevels.get(id))) && lit(master))
  const playing = { tracks: Object.fromEntries(ids.map((id) => [id, trackLevels.get(id)])), master: { ...master } }
  results['playing: every track reports a level above zero under its own id'] = ids.every((id) => lit(trackLevels.get(id)))
  results['playing: the master reports a level above zero'] = lit(master)
  results['playing: only the project tracks are reported'] = [...trackLevels.keys()].every((id) => ids.includes(id))
  results['playing: the master carries at least the loudest track'] = master.left >= Math.max(...ids.map((id) => trackLevels.get(id)?.left ?? 0)) * 0.99

  const before = masterUpdates
  const startedAt = performance.now()
  await until('thirty updates', () => masterUpdates - before >= 30)
  const updatesPerSecond = 30 / ((performance.now() - startedAt) / 1000)
  results['playing: the meters update about thirty times a second'] = updatesPerSecond > 15 && updatesPerSecond < 45

  await controller.pause(0)
  await until('every level back at zero after pause', () => ids.every((id) => (trackLevels.get(id)?.left ?? 1) === 0 && (trackLevels.get(id)?.right ?? 1) === 0) && master.left === 0 && master.right === 0)
  results['paused: every track and the master read zero'] = ids.every((id) => trackLevels.get(id)?.left === 0) && master.left === 0 && master.right === 0

  if (await controller.start(transport('playing')) !== 'started') throw new Error(`The portable controller did not restart: ${faults.join(' | ')}`)
  await until('the levels lit again', () => ids.every((id) => lit(trackLevels.get(id))) && lit(master))
  results['restarted: the levels rise again'] = ids.every((id) => lit(trackLevels.get(id))) && lit(master)

  await controller.dispose()
  results['disposed: every track and the master read zero'] = ids.every((id) => trackLevels.get(id)?.left === 0) && master.left === 0 && master.right === 0

  stopTracks()
  stopMaster()
  Object.assign(window, { __browserFixtureResults: results, __browserFixtureData: { playing, updatesPerSecond } })
  await controller.destroy()
}

run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error instanceof Error ? error.stack : error) }) })
