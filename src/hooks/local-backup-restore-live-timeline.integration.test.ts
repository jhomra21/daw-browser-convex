// Restoring a cloud backup rewrites the stored project beside the open timeline. Failure caught: after the restore the tempo field
// and the timeline kept showing the state from before it (a clip made in this session stayed on its track) until the page reloaded.
import 'fake-indexeddb/auto'
import { afterEach, expect, test } from 'bun:test'
import { createSignal, flush } from 'solid-js'
import { AudioEngine } from '@daw-browser/audio-engine/audio-engine'
import { createLocalProject } from '~/lib/local-project-db'
import { buildProjectManifest } from '~/lib/project-manifest'
import { resolveTimelineTracks } from '~/lib/resolve-timeline-tracks'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { readFlattenTrack } from '~/lib/freeze/local-flatten-test-support'
import { resetHermeticBrowserEnvironment } from '~/lib/test/hermetic-browser-environment'
import { createFlushedRoot, flushChain } from '~/test-support/create-flushed-root'
import { installFetch } from '~/test-support/install-fetch'
import { useLocalProjectActions } from './useLocalProjectActions'
import { useMissingMediaRecovery } from './useLocalTimelineMediaRecovery'
import { useTimelinePreferences } from './useTimelinePreferences'
import { useTimelineProjectionState } from './useTimelineProjectionState'

afterEach(resetHermeticBrowserEnvironment)

const until = async (read: () => unknown, expected: unknown) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    flushChain()

    if (JSON.stringify(read()) === JSON.stringify(expected)) return
    await Bun.sleep(5)
  }

  expect(read()).toEqual(expected)
}

// Mounts the hooks the open timeline of a local project is made of, with a cloud backup of the project as it is now.
const openProjectWithBackup = async () => {
  const project = await createLocalProject(`Restore ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const track = (await repository.loadSnapshot()).tracks[0]

  if (!track) throw new Error('Expected the default track.')

  const manifest = await buildProjectManifest(projectId)
  const restoreFetch = installFetch(async () => Response.json({ manifest, manifestVersion: 'version-1' }))
  let dispose = () => {}

  const { actions, preferences, projection, recovery } = createFlushedRoot((cleanup) => {
    dispose = cleanup
    const [id] = createSignal(projectId)
    const [generation] = createSignal(1)
    const actions = useLocalProjectActions({ projectId: id, userId: () => undefined, navigateToRoom: () => {}, notify: () => {} })
    const preferences = useTimelinePreferences({ projectId: id })

    const projection = useTimelineProjectionState({
      projectId: id, serverData: () => undefined, rememberTrackProjection: () => {}, rememberClipHistoryRef: () => {},
    })

    const recovery = useMissingMediaRecovery({
      projectId: id,
      mountedProjectGeneration: generation,
      remoteTimelineAvailable: () => false,
      localTimelineReloadVersion: actions.localTimelineReloadVersion,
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

    return { actions, preferences, projection, recovery }
  })

  const clipIds = () => resolveTimelineTracks({
    projectId,
    server: { localSnapshot: recovery.localTimelineSnapshot() },
    client: {
      mix: { syncMix: true, writableTrackIds: new Set(), localByTrackId: {}, pendingSharedTrackVolumes: new Map(), pendingSharedTrackPans: new Map(), pendingSharedTrackRouting: new Map(), pendingSharedMixByTrackId: new Map() },
      tracks: { pendingEntriesById: projection.pendingTrackEntriesById(), removedIds: projection.removedTrackIds(), pendingLocksById: projection.pendingTrackLocksById(), historyRefsById: new Map(), namesByHistoryRef: new Map() },
      clips: { pendingCreatesById: projection.pendingClipCreatesById(), removedIds: projection.removedClipIds(), committedEditsById: projection.committedClipEditsById(), draftEditsById: new Map(), previewByTrackId: new Map(), historyRefsById: new Map() },
    },
    buffers: { getBuffer: () => undefined, getMediaStatus: () => undefined },
  }).flatMap((resolved) => resolved.clips.map((clip) => clip.id))

  await recovery.reloadLocalTimeline({ projectId, mountedProjectGeneration: 1 })

  return {
    actions, preferences, clipIds, repository,
    // A clip made after the backup: written to the stored project and held by the open timeline as a pending create.
    createSessionClip: async () => {
      await repository.createClip({ id: 'session-clip', trackId: track.id, startSec: 0, duration: 1, midi: { wave: 'sine', notes: [{ beat: 0, length: 1, pitch: 60 }] } })
      for (const clip of (await readFlattenTrack(projectId, track.id))?.clips ?? []) projection.insertLocalClip(track.id, clip)
    },
    close: () => { dispose(); restoreFetch() },
  }
}

test('restoring a cloud backup shows the backed-up tempo in the open project without a reload', async () => {
  const open = await openProjectWithBackup()

  try {
    await until(open.preferences.bpm, 120)
    await open.repository.setProjectTempo(300)
    await until(open.preferences.bpm, 300)

    await open.actions.confirmRestoreCloudBackup()
    await until(open.preferences.bpm, 120)
  } finally { open.close() }
}, 30_000)

test('restoring a cloud backup removes a clip made after it from the open timeline without a reload', async () => {
  const open = await openProjectWithBackup()

  try {
    await open.createSessionClip()
    await until(open.clipIds, ['session-clip'])

    await open.actions.confirmRestoreCloudBackup()
    await until(open.clipIds, [])
  } finally { open.close() }
}, 30_000)
