import type { ControlActionV1, ProjectSnapshotV2 } from '@daw-browser/control'

export type TimelineRenameTarget =
  | { kind: 'clip'; id: string }
  | { kind: 'locator'; id: string }
  | { kind: 'track'; id: string }

// A track or a clip: what the control path renames and history records.
export type NamedTimelineTarget = Exclude<TimelineRenameTarget, { kind: 'locator' }>

export const resolveTimelineRenameTarget = (input: {
  selectedClipIds: readonly string[]
  // The one selected clip is inside a collapsed track or group, so it has no editor to open.
  selectedClipHidden?: boolean
  focusedLocatorId: string | undefined
  selectedTrackId: string | undefined
}): TimelineRenameTarget | undefined => {
  const [clipId] = input.selectedClipIds
  const oneClip = input.selectedClipIds.length === 1 && clipId !== undefined

  if (oneClip && !input.selectedClipHidden) return { kind: 'clip', id: clipId }

  if (input.focusedLocatorId) return { kind: 'locator', id: input.focusedLocatorId }

  // Selecting clips selects their track too, which does not make that track the one to rename, unless the clip is hidden.
  if ((input.selectedClipIds.length === 0 || oneClip) && input.selectedTrackId) return { kind: 'track', id: input.selectedTrackId }

  return undefined
}

export const resolveTimelineRenameValue = (value: string, previous: string) => {
  const name = value.trim()

  return !name || name === previous ? undefined : name
}

export const timelineRenameAction = (target: NamedTimelineTarget, name: string): ControlActionV1 => (
  target.kind === 'track'
    ? { kind: 'track.rename', track: { source: 'persisted', id: target.id }, name }
    : { kind: 'clip.rename', clip: { source: 'persisted', id: target.id }, name }
)

// The name the project stores for the target, or undefined when the project no longer has it.
export const storedTimelineName = (snapshot: ProjectSnapshotV2, target: NamedTimelineTarget) => (
  target.kind === 'track'
    ? snapshot.tracks.find((track) => track.id === target.id)?.name
    : snapshot.clips.find((clip) => clip.id === target.id)?.name
)
