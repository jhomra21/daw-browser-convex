export type TimelineRenameTarget =
  | { kind: 'clip'; id: string }
  | { kind: 'locator'; id: string }
  | { kind: 'track'; id: string }

export const resolveTimelineRenameTarget = (input: {
  selectedClipIds: readonly string[]
  focusedLocatorId: string | undefined
  selectedTrackId: string | undefined
}): TimelineRenameTarget | undefined => {
  const [clipId] = input.selectedClipIds

  if (input.selectedClipIds.length === 1 && clipId !== undefined) return { kind: 'clip', id: clipId }

  if (input.focusedLocatorId) return { kind: 'locator', id: input.focusedLocatorId }

  if (input.selectedTrackId) return { kind: 'track', id: input.selectedTrackId }

  return undefined
}

export const resolveTimelineRenameValue = (value: string, previous: string) => {
  const name = value.trim()

  return !name || name === previous ? undefined : name
}
