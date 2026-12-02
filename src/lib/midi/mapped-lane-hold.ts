type Lane = { targetKey: string; enabled: boolean }

const enabledKeys = (lanes: readonly Lane[]) => new Set(lanes.flatMap((lane) => lane.enabled ? [lane.targetKey] : []))

// The lanes a controller still holds after the project's lanes were replaced: a lane another editor removed or disabled has
// nothing left to hold, and every other lane stays held until its owner re-enables it.
export const heldAfterRowUpdate = (held: ReadonlySet<string>, lanes: readonly Lane[]): ReadonlySet<string> => {
  const enabled = enabledKeys(lanes)
  const kept = [...held].filter((targetKey) => enabled.has(targetKey))

  return kept.length === held.size ? held : new Set(kept)
}

// What a controller shows over the project: its value for a lane it holds, and for a parameter with no lane to take over.
// A re-enabled lane shows its automation again, whether or not the controller's last value has been saved yet.
export const mappedValuesShown = (
  mapped: ReadonlyMap<string, number>,
  lanes: readonly Lane[],
  held: ReadonlySet<string>,
): ReadonlyMap<string, number> => {
  const enabled = enabledKeys(lanes)

  return new Map([...mapped].filter(([targetKey]) => held.has(targetKey) || !enabled.has(targetKey)))
}
