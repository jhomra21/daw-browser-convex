// Which pending overlay entries have a finished write. A finished write lets its entry go at the next server snapshot,
// so the server's newer value (a collaborator's) replaces ours instead of the overlay hiding it forever. Entries are
// keyed by string; `touch` marks a new value for a key, so an older write finishing cannot settle a newer value.
export const createWriteLedger = () => {
  const versions = new Map<string, number>()
  const finished = new Set<string>()

  const touch = (key: string) => {
    versions.set(key, (versions.get(key) ?? 0) + 1)
    finished.delete(key)
  }

  // Call when a write for these keys is issued; the keys are read as they stand now.
  const issue = (keys: readonly string[]) => {
    const issued = keys.map((key) => [key, versions.get(key) ?? 0] as const)
    const current = () => issued.flatMap(([key, version]) => ((versions.get(key) ?? 0) === version ? [key] : []))

    return {
      accepted: () => { for (const key of current()) finished.add(key) },
      // The keys whose value this write still owns.
      owned: current,
    }
  }

  // True once for a key whose write finished: the overlay goes at this snapshot.
  const consume = (key: string) => finished.delete(key)

  const reset = () => {
    versions.clear()
    finished.clear()
  }

  return { touch, issue, consume, reset }
}

export const writeLedgerKey = (trackId: string, part: string) => `${trackId}\u0000${part}`
