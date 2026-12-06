import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import type { Track } from '@daw-browser/timeline-core/types'
import { createRoot, flush } from 'solid-js'
import { convexApi, convexClient } from '~/lib/convex'
import { createLocalProject } from '~/lib/local-project-db'
import { createProjectControlClient, type ProjectControlClient } from '~/lib/project-control-client'
import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { execRedo, execUndo, type Deps } from '~/lib/undo/exec'
import type { HistoryEntry } from '~/lib/undo/types'
import { unusedHistoryActions } from '~/test-support/unused-history-actions'
import { createTimelineRename } from './create-timeline-rename'

// Setters apply at the next flush.
const editing = (rename: ReturnType<typeof createTimelineRename>) => {
  flush()

  return rename.editing()
}

type Scenario = {
  viewer?: boolean
  lockedBy?: string
  collapsed?: boolean
  collapsedGroup?: boolean
  selectedClipIds?: Array<'intro' | 'verse'>
  selectedTrackId?: 'keys' | 'drums'
  focusedLocatorId?: string
  failCommits?: boolean
}

const midi = { wave: 'sine' as const, notes: [{ id: 'n', beat: 0, length: 2, pitch: 60, velocity: 1 }] }

const setup = async (scenario: Scenario = {}) => {
  const project = await createLocalProject(`Rename ${crypto.randomUUID()}`)
  const repository = createLocalTimelineRepository(project.id)
  const keys = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
  const drums = await repository.createTrack({ name: 'Drums', kind: 'instrument' })
  const intro = await repository.createClip({ trackId: keys.id, startSec: 0, duration: 2, name: 'Intro', midi })
  const verse = await repository.createClip({ trackId: keys.id, startSec: 4, duration: 2, name: 'Verse', midi })
  const real = createProjectControlClient({ projectId: project.id, convexClient, convexApi })

  const control: ProjectControlClient = scenario.failCommits
    ? { ...real, commitV1: async () => { throw new Error('Affected track is locked by another user.') } }
    : real

  const groupTrack: Track = { id: 'group', name: 'Group', volume: 1, kind: 'instrument', channelRole: 'group', collapsed: true, clips: [] }

  const tracks: Track[] = [
    ...(scenario.collapsedGroup ? [groupTrack] : []),
    { id: keys.id, name: 'Keys', volume: 1, kind: 'instrument', lockedBy: scenario.lockedBy, collapsed: scenario.collapsed, groupId: scenario.collapsedGroup ? 'group' : undefined, clips: [intro, verse].map((clip) => ({ id: clip.id, name: clip.name, startSec: clip.startSec, duration: clip.duration, color: 'clip-midi' })) },
    { id: drums.id, name: 'Drums', volume: 1, kind: 'instrument', clips: [] },
  ]

  const ids = { keys: keys.id, drums: drums.id, intro: intro.id, verse: verse.id }
  const history: HistoryEntry[] = []
  const notices: Array<[string, string]> = []
  const renamingLocators: Array<string | undefined> = []
  let refreshes = 0

  const rename = createRoot(() => createTimelineRename({
    projectId: () => project.id,
    control: () => control,
    userId: () => 'user',
    tracks: () => tracks,
    canEdit: () => !scenario.viewer,
    selectedClipIds: () => new Set((scenario.selectedClipIds ?? []).map((name) => ids[name])),
    selectedTrackId: () => scenario.selectedTrackId ? ids[scenario.selectedTrackId] : '',
    focusedLocatorId: () => scenario.focusedLocatorId,
    locators: { setRenamingId: (id) => { renamingLocators.push(id) } },
    pushHistory: (entry) => { history.push(entry) },
    trackEdit: (edit) => edit,
    notify: (title, message) => { notices.push([title, message]) },
    refreshLocalTimeline: async () => { refreshes++ },
  }))

  const names = async () => {
    const snapshot = await real.snapshotV2()

    // A new project starts with a track of its own; only the fixture's tracks are read.
    return {
      tracks: [ids.keys, ids.drums].map((id) => snapshot.tracks.find((track) => track.id === id)?.name),
      clips: snapshot.clips.map((clip) => clip.name).sort(),
    }
  }

  const deps: Deps = {
    convexClient,
    convexApi,
    getTracks: () => tracks,
    getHistoryEntries: () => [],
    projectId: project.id,
    userId: 'user',
    persistLocalMix: () => undefined,
    grantTrackWrite: () => undefined,
    grantClipWrite: () => undefined,
    controlClient: real,
    actions: { ...unusedHistoryActions, refreshLocalTimeline: async () => { refreshes++ } },
  }

  return { rename, ids, history, notices, renamingLocators, names, deps, refreshes: () => refreshes }
}

test('Rename resolves one selected clip, then a focused locator, then the selected track, and otherwise does nothing', async () => {
  const clip = await setup({ selectedClipIds: ['intro'], focusedLocatorId: 'locator-1', selectedTrackId: 'keys' })
  expect(clip.rename.start()).toBe(true)
  expect(editing(clip.rename)).toEqual({ kind: 'clip', id: clip.ids.intro })

  const locator = await setup({ focusedLocatorId: 'locator-1', selectedTrackId: 'keys' })
  expect(locator.rename.start()).toBe(true)
  expect(locator.renamingLocators).toEqual(['locator-1'])
  expect(editing(locator.rename)).toBeUndefined()

  const track = await setup({ selectedTrackId: 'drums' })
  expect(track.rename.start()).toBe(true)
  expect(editing(track.rename)).toEqual({ kind: 'track', id: track.ids.drums })

  const several = await setup({ selectedClipIds: ['intro', 'verse'] })
  expect(several.rename.start()).toBe(false)
  expect(editing(several.rename)).toBeUndefined()

  const nothing = await setup()
  expect(nothing.rename.start()).toBe(false)
  expect(editing(nothing.rename)).toBeUndefined()
})

test('a collapsed clip falls through to the focused locator and then selected track', async () => {
  const collapsedTrack = await setup({ collapsed: true, selectedClipIds: ['intro'], focusedLocatorId: 'locator-1', selectedTrackId: 'keys' })
  expect(collapsedTrack.rename.start()).toBe(true)
  expect(collapsedTrack.renamingLocators).toEqual(['locator-1'])
  expect(editing(collapsedTrack.rename)).toBeUndefined()

  const collapsedGroup = await setup({ collapsedGroup: true, selectedClipIds: ['intro'], selectedTrackId: 'keys' })
  expect(collapsedGroup.rename.start()).toBe(true)
  expect(editing(collapsedGroup.rename)).toEqual({ kind: 'track', id: collapsedGroup.ids.keys })

  const noFallback = await setup({ collapsed: true, selectedClipIds: ['intro'] })
  expect(noFallback.rename.start()).toBe(false)
  expect(editing(noFallback.rename)).toBeUndefined()
})

test('a viewer opens no editor, and a track locked by another user refuses with the notice', async () => {
  const viewer = await setup({ viewer: true, selectedTrackId: 'keys' })
  expect(viewer.rename.start()).toBe(true)
  expect(editing(viewer.rename)).toBeUndefined()
  expect(viewer.notices).toEqual([])

  const viewerLocator = await setup({ viewer: true, focusedLocatorId: 'locator-1' })
  expect(viewerLocator.rename.start()).toBe(true)
  expect(viewerLocator.renamingLocators).toEqual([])

  const locked = await setup({ lockedBy: 'someone-else', selectedTrackId: 'keys' })
  expect(locked.rename.start()).toBe(true)
  expect(editing(locked.rename)).toBeUndefined()
  expect(locked.notices).toEqual([['Rename', 'This track is locked by another collaborator.']])

  const lockedClip = await setup({ lockedBy: 'someone-else', selectedClipIds: ['intro'] })
  expect(lockedClip.rename.start()).toBe(true)
  expect(editing(lockedClip.rename)).toBeUndefined()
  expect(lockedClip.notices.length).toBe(1)

  const own = await setup({ lockedBy: 'user', selectedTrackId: 'keys' })
  expect(own.rename.start()).toBe(true)
  expect(editing(own.rename)).toEqual({ kind: 'track', id: own.ids.keys })
})

test('a track rename persists, closes the editor and records one undoable history entry', async () => {
  const { rename, ids, history, names, deps, refreshes } = await setup({ selectedTrackId: 'keys' })
  rename.start()

  expect(await rename.finish({ kind: 'track', id: ids.keys }, '  Lead  ')).toBe(true)
  expect(editing(rename)).toBeUndefined()
  expect((await names()).tracks).toEqual(['Lead', 'Drums'])
  expect(history.map((entry) => entry.type)).toEqual(['name-change'])
  expect(refreshes()).toBe(1)

  await execUndo(history[0]!, deps)
  expect((await names()).tracks).toEqual(['Keys', 'Drums'])

  await execRedo(history[0]!, deps)
  expect((await names()).tracks).toEqual(['Lead', 'Drums'])
})

test('a clip rename persists and undoes and redoes through history', async () => {
  const { rename, ids, history, names, deps } = await setup({ selectedClipIds: ['verse'] })
  rename.start()

  expect(await rename.finish({ kind: 'clip', id: ids.verse }, 'Chorus')).toBe(true)
  expect((await names()).clips).toEqual(['Chorus', 'Intro'])
  expect(history.map((entry) => entry.type)).toEqual(['name-change'])

  await execUndo(history[0]!, deps)
  expect((await names()).clips).toEqual(['Intro', 'Verse'])

  await execRedo(history[0]!, deps)
  expect((await names()).clips).toEqual(['Chorus', 'Intro'])
})

test('Escape, an empty name and an unchanged name write nothing and record no history', async () => {
  const { rename, ids, history, names, refreshes } = await setup({ selectedTrackId: 'keys' })
  const target = { kind: 'track' as const, id: ids.keys }

  rename.start()
  expect(await rename.finish(target, undefined)).toBe(false)
  expect(editing(rename)).toBeUndefined()

  rename.start()
  expect(await rename.finish(target, '   ')).toBe(false)

  rename.start()
  expect(await rename.finish(target, ' Keys ')).toBe(false)

  expect(await names()).toEqual({ tracks: ['Keys', 'Drums'], clips: ['Intro', 'Verse'] })
  expect(history).toEqual([])
  expect(refreshes()).toBe(0)
})

test('a refused commit reports the reason and records no history', async () => {
  const { rename, ids, history, notices, names } = await setup({ failCommits: true, selectedTrackId: 'keys' })
  rename.start()

  expect(await rename.finish({ kind: 'track', id: ids.keys }, 'Lead')).toBe(false)
  expect(notices).toEqual([['Rename', 'Affected track is locked by another user.']])
  expect(history).toEqual([])
  expect((await names()).tracks).toEqual(['Keys', 'Drums'])
})

test('renames submitted before a project switch still commit to their own project, with their own history refs', async () => {
  const project = async () => {
    const created = await createLocalProject(`Switch ${crypto.randomUUID()}`)
    const repository = createLocalTimelineRepository(created.id)
    const track = await repository.createTrack({ name: 'Keys', kind: 'instrument' })
    const clip = await repository.createClip({ trackId: track.id, startSec: 0, duration: 2, name: 'Intro', midi })
    const control = createProjectControlClient({ projectId: created.id, convexClient, convexApi })

    const tracks: Track[] = [
      { id: track.id, name: 'Keys', volume: 1, kind: 'instrument', clips: [{ id: clip.id, name: 'Intro', startSec: 0, duration: 2, color: 'clip-midi' }] },
    ]

    return { id: created.id, trackId: track.id, clipId: clip.id, control, tracks }
  }

  const first = await project()
  const second = await project()
  let current = first
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  const history: HistoryEntry[] = []
  let refreshes = 0

  // The first project's commits wait behind a slow server.
  const slowControl: ProjectControlClient = {
    ...first.control,
    commitV1: async (...args) => {
      await gate

      return first.control.commitV1(...args)
    },
  }

  const rename = createRoot(() => createTimelineRename({
    projectId: () => current.id,
    control: () => current === first ? slowControl : current.control,
    userId: () => 'user',
    tracks: () => current.tracks,
    canEdit: () => true,
    selectedClipIds: () => new Set(),
    selectedTrackId: () => '',
    locators: { setRenamingId: () => undefined },
    pushHistory: (entry) => { history.push(entry) },
    trackEdit: (edit) => edit,
    notify: () => undefined,
    refreshLocalTimeline: async () => { refreshes++ },
  }))

  const track = rename.finish({ kind: 'track', id: first.trackId }, 'Lead')
  const clip = rename.finish({ kind: 'clip', id: first.clipId }, 'Hook')
  current = second
  release()

  expect(await Promise.all([track, clip])).toEqual([true, true])

  const names = async (of: typeof first) => {
    const snapshot = await of.control.snapshotV2()

    return [snapshot.tracks.find((candidate) => candidate.id === of.trackId)?.name, snapshot.clips.find((candidate) => candidate.id === of.clipId)?.name]
  }

  expect(await names(first)).toEqual(['Lead', 'Hook'])
  expect(await names(second)).toEqual(['Keys', 'Intro'])

  expect(history.map((entry) => [entry.projectId, entry.type === 'name-change' ? entry.data.ref : undefined])).toEqual([
    [first.id, first.trackId],
    [first.id, first.clipId],
  ])

  expect(refreshes).toBe(0)
})
