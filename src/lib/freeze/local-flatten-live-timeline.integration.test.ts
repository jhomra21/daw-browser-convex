// A local Flatten rewrites rows beside the timeline's overlays. A MIDI clip the user created in this session is still held as a pending
// create with the same id the flattened audio clip keeps, so without a reload the open timeline kept drawing (and playback kept
// compiling) the MIDI clip. Failure caught: after Flatten and the timeline refresh, a clip of the track still has MIDI.
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createSignal } from 'solid-js'
import { AudioEngine } from '@daw-browser/audio-engine/audio-engine'
import { useMissingMediaRecovery } from '~/hooks/useLocalTimelineMediaRecovery'
import { useTimelineProjectionState } from '~/hooks/useTimelineProjectionState'
import { resolveTimelineTracks } from '~/lib/resolve-timeline-tracks'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { createFlushedRoot, flushChain } from '~/test-support/create-flushed-root'
import { flattenTrack } from './flatten-track'
import { FLATTEN_BPM, readFlattenTrack, seedFlattenableProject } from './local-flatten-test-support'

let fakeOpfs: ReturnType<typeof installFakeOpfs>

beforeAll(() => { fakeOpfs = installFakeOpfs() })

afterAll(() => fakeOpfs.restore())

test('after a local Flatten the open timeline holds audio clips on an audio track without a reload', async () => {
  const seeded = await seedFlattenableProject()
  const frozen = await readFlattenTrack(seeded.projectId, seeded.keys.id)
  const midiClips = frozen?.clips.filter((clip) => clip.midi) ?? []
  expect(midiClips.length).toBeGreaterThan(0)

  let dispose = () => {}

  const { projection, recovery } = createFlushedRoot((cleanup) => {
    dispose = cleanup
    const [projectId] = createSignal(seeded.projectId)
    const [generation] = createSignal(1)
    const [reloadVersion] = createSignal(0)

    const projection = useTimelineProjectionState({
      projectId, serverData: () => undefined, rememberTrackProjection: () => {}, rememberClipHistoryRef: () => {},
    })

    const recovery = useMissingMediaRecovery({
      projectId,
      mountedProjectGeneration: generation,
      remoteTimelineAvailable: () => false,
      localTimelineReloadVersion: reloadVersion,
      userId: () => undefined,
      renderTracks: () => [],
      audioEngine: new AudioEngine(),
      audioBufferCache: { storeBuffer: () => undefined, storeBuffers: () => undefined, removeBuffer: () => undefined },
      getClipBuffer: () => undefined,
      preloadClipBuffer: async () => undefined,
      removeClip: async () => false,
      projection,
      selection: { selectedClip: () => null, setSelectedClip: () => undefined, setSelectedClipIds: () => undefined, selectTrackTarget: () => undefined },
    })

    return { projection, recovery }
  })

  const resolveKeys = () => resolveTimelineTracks({
    projectId: seeded.projectId,
    server: { localSnapshot: recovery.localTimelineSnapshot() },
    client: {
      mix: { syncMix: true, writableTrackIds: new Set(), localByTrackId: {}, pendingSharedTrackVolumes: new Map(), pendingSharedTrackPans: new Map(), pendingSharedTrackRouting: new Map(), pendingSharedMixByTrackId: new Map() },
      tracks: { pendingEntriesById: projection.pendingTrackEntriesById(), removedIds: projection.removedTrackIds(), pendingLocksById: projection.pendingTrackLocksById(), historyRefsById: new Map(), namesByHistoryRef: new Map() },
      clips: { pendingCreatesById: projection.pendingClipCreatesById(), removedIds: projection.removedClipIds(), committedEditsById: projection.committedClipEditsById(), draftEditsById: new Map(), previewByTrackId: new Map(), historyRefsById: new Map() },
    },
    buffers: { getBuffer: () => undefined, getMediaStatus: () => undefined },
  }).find((track) => track.id === seeded.keys.id)

  try {
    const guard = { projectId: seeded.projectId, mountedProjectGeneration: 1 }
    await recovery.reloadLocalTimeline(guard)

    // The user made these clips in this session: the projection still holds them as pending creates.
    for (const clip of midiClips) projection.insertLocalClip(seeded.keys.id, clip)
    flushChain()
    expect(resolveKeys()?.clips.every((clip) => clip.midi)).toBe(true)

    const outcome = await flattenTrack({
      projectId: seeded.projectId,
      project: { kind: 'local' },
      trackId: seeded.keys.id,
      bpm: FLATTEN_BPM,
      readTrack: (trackId) => readFlattenTrack(seeded.projectId, trackId),
      refreshTimeline: () => recovery.reloadLocalTimeline({ ...guard, authoritative: true }),
      pushHistory: () => {},
    })

    expect(outcome).toEqual({ type: 'flattened' })
    flushChain()

    const keys = resolveKeys()
    expect(keys?.kind).toBe('audio')
    expect(keys?.clips.length).toBeGreaterThan(0)
    expect(keys?.clips.filter((clip) => clip.midi)).toEqual([])
    expect(keys?.clips.every((clip) => clip.sourceKind === 'recording' && clip.sourceAssetKey === seeded.asset.id)).toBe(true)
  } finally { dispose() }
}, 60_000)
