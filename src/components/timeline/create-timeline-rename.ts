import { createSignal, type Accessor } from 'solid-js'
import { readControlErrorV1 } from '@daw-browser/control'
import { isLocalId } from '@daw-browser/shared'
import type { Track } from '@daw-browser/timeline-core/types'
import type { ProjectControlClient } from '~/lib/project-control-client'
import { commitKeyedProjectAction } from '~/lib/project-control-commit'
import {
  resolveTimelineRenameTarget,
  resolveTimelineRenameValue,
  storedTimelineName,
  timelineRenameAction,
  type NamedTimelineTarget,
  type TimelineRenameTarget,
} from '~/lib/timeline-rename'
import type { TrackEdit } from '~/hooks/useTimelineHistory'
import { buildNameHistoryEntry } from '~/lib/undo/builders'
import { getClipHistoryRef, getTrackHistoryRef } from '~/lib/undo/refs'
import type { HistoryEntry } from '~/lib/undo/types'
import type { LocatorRulerModel } from './create-timeline-locators'

type Options = {
  projectId: Accessor<string>
  control: Accessor<ProjectControlClient>
  userId: Accessor<string | undefined>
  tracks: Accessor<readonly Track[]>
  // False for a viewer, whose edits the project refuses.
  canEdit: Accessor<boolean>
  selectedClipIds: Accessor<ReadonlySet<string>>
  selectedTrackId: Accessor<string>
  // The locator marker that has keyboard focus. Read from the document unless a caller supplies it.
  focusedLocatorId?: Accessor<string | undefined>
  locators: Pick<LocatorRulerModel, 'setRenamingId'>
  pushHistory: (entry: HistoryEntry) => void
  trackEdit: TrackEdit
  notify: (title: string, message: string) => void
  // A local project's timeline is rebuilt from its stored rows after a committed edit.
  refreshLocalTimeline: () => Promise<void>
}

// The project, its control client and the target's history ref as of the moment the edit was submitted: a project switched to
// while the edit waits in the queue neither receives it nor shapes its history entry.
type Submission = { projectId: string; control: ProjectControlClient; ref: string }

// What the track header and the clip need of Rename: which one is being edited, and how an edit starts and ends.
export type TimelineRenameModel = {
  editing: Accessor<NamedTimelineTarget | undefined>
  // Opens the in-place editor, or the locator's, for the target. A viewer, or a track locked by another user, gets none.
  begin: (target: TimelineRenameTarget) => void
  // Closes the editor and saves the typed name. Resolves true when the project's name changed; undefined, an empty
  // name and an unchanged name save nothing.
  finish: (target: NamedTimelineTarget, value: string | undefined) => Promise<boolean>
}

const focusedLocatorInDocument = () => (
  document.activeElement?.closest('[data-locator-id]')?.getAttribute('data-locator-id') ?? undefined
)

const sameTarget = (left: NamedTimelineTarget | undefined, right: NamedTimelineTarget) => left?.kind === right.kind && left.id === right.id

// Rename for tracks, clips and locators: which item the command acts on, the editing state, and the saved edit with its undo entry.
export const createTimelineRename = (options: Options) => {
  const [editing, setEditing] = createSignal<NamedTimelineTarget>()
  const focusedLocatorId = options.focusedLocatorId ?? focusedLocatorInDocument

  const trackOf = (target: NamedTimelineTarget) => options.tracks().find((track) => (
    target.kind === 'track' ? track.id === target.id : track.clips.some((clip) => clip.id === target.id)
  ))

  const clipOf = (track: Track | undefined, target: NamedTimelineTarget) => track?.clips.find((clip) => clip.id === target.id)

  const nameOf = (target: NamedTimelineTarget) => {
    const track = trackOf(target)

    return target.kind === 'track' ? track?.name : clipOf(track, target)?.name
  }

  const historyRefOf = (target: NamedTimelineTarget) => {
    const track = trackOf(target)

    return target.kind === 'track' ? getTrackHistoryRef(track) : getClipHistoryRef(clipOf(track, target))
  }

  const begin = (target: TimelineRenameTarget) => {
    if (!options.canEdit()) return

    if (target.kind === 'locator') {
      options.locators.setRenamingId(target.id)

      return
    }

    const track = trackOf(target)

    if (!track) return

    if (track.lockedBy && track.lockedBy !== options.userId()) {
      options.notify('Rename', 'This track is locked by another collaborator.')

      return
    }

    setEditing(target)
  }

  // One edit at a time: each is built from the project as the one before left it, and its history entry is recorded in commit order.
  let queue: Promise<unknown> = Promise.resolve()

  const save = async (target: NamedTimelineTarget, name: string, { projectId, control, ref }: Submission) => {
    try {
      const { before, committed } = await commitKeyedProjectAction(control, projectId, (fresh) => {
        const stored = storedTimelineName(fresh, target)

        return stored === undefined || stored === name ? undefined : timelineRenameAction(target, name)
      })

      const from = storedTimelineName(before, target)

      if (!committed || from === undefined) return false
      options.pushHistory(buildNameHistoryEntry({ projectId, target: target.kind, ref, from, to: name }))

      if (isLocalId('project', projectId) && options.projectId() === projectId) await options.refreshLocalTimeline()

      return true
    } catch (cause) {
      options.notify('Rename', readControlErrorV1(cause)?.message ?? (cause instanceof Error ? cause.message : 'The name could not be saved.'))

      return false
    }
  }

  const finish = (target: NamedTimelineTarget, value: string | undefined) => {
    setEditing((current) => sameTarget(current, target) ? undefined : current)
    const previous = nameOf(target)
    const name = value === undefined || previous === undefined ? undefined : resolveTimelineRenameValue(value, previous)

    if (name === undefined) return Promise.resolve(false)
    const submission = { projectId: options.projectId(), control: options.control(), ref: historyRefOf(target) }
    const edit = options.trackEdit(queue.then(() => save(target, name, submission)))
    queue = edit

    return edit
  }

  // The command: true when the key found something to rename, even if the project refuses it, so the browser keeps its own Cmd/Ctrl+R out of it.
  const start = () => {
    const tracks = options.tracks()
    const selectedClipIds = [...options.selectedClipIds()]
    const trackById = new Map(tracks.map((track) => [track.id, track]))
    const trackByClipId = new Map<string, Track>()

    for (const track of tracks) {
      for (const clip of track.clips) trackByClipId.set(clip.id, track)
    }

    const collapsedClipIds = new Set(selectedClipIds.filter((clipId) => {
      const owner = trackByClipId.get(clipId)

      if (!owner) return false

      if (owner.collapsed === true) return true

      let parentId = owner.groupId

      while (parentId) {
        const parent = trackById.get(parentId)

        if (!parent) return false

        if (parent.collapsed === true) return true
        parentId = parent.groupId
      }

      return false
    }))

    const target = resolveTimelineRenameTarget({
      selectedClipIds,
      collapsedClipIds,
      focusedLocatorId: focusedLocatorId(),
      selectedTrackId: options.selectedTrackId() || undefined,
    })

    if (!target) return false
    begin(target)

    return true
  }

  return { editing, begin, finish, start }
}
