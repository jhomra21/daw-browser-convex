/**
 * The name a new track gets when the user gave none: "Track N" after its position, "Group" for a group, "Return N" for a return.
 * It skips every name in `existingNames`, so callers pass the tracks that exist and the ones still being created.
 */
export const defaultTrackName = (existingNames: Iterable<string>, channelRole: string | undefined, creationIndex: number) => {
  const taken = new Set(existingNames)
  const prefix = channelRole === 'group' ? 'Group' : channelRole === 'return' ? 'Return' : 'Track'

  if (channelRole === 'group' && !taken.has(prefix)) return prefix

  let number = channelRole === 'group' ? 2 : creationIndex + 1

  while (taken.has(`${prefix} ${number}`)) number += 1

  return `${prefix} ${number}`
}
