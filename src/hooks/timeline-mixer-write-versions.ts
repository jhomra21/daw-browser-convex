// A write may only roll back the overlay entry it still owns. `touch` marks a new value for a key, so a write issued
// for an older value finds the key no longer its own and leaves the newer edit alone, whatever the two values are.
export const createWriteVersions = () => {
  const versions = new Map<string, number>()

  const touch = (key: string) => { versions.set(key, (versions.get(key) ?? 0) + 1) }

  // Call when a write for these keys is issued; the returned function lists the keys it still owns.
  const issue = (keys: readonly string[]) => {
    const issued = keys.map((key): [string, number] => [key, versions.get(key) ?? 0])

    return () => issued.flatMap(([key, version]) => ((versions.get(key) ?? 0) === version ? [key] : []))
  }

  return { touch, issue }
}

export const writeVersionKey = (trackId: string, part: string) => `${trackId}\u0000${part}`
