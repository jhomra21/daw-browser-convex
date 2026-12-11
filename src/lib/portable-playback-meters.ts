import { nativeGraphNodeId } from "@daw-browser/audio-engine/native-host-wire"
import type { MasterStereoLevelsListener, TrackStereoLevels, TrackStereoLevelsBatch } from "@daw-browser/audio-engine/audio-engine"
import type { OutputMeterEntry } from "@daw-browser/audio-engine/output-meter"
import type { PortableSession } from "~/lib/portable-paged-sources"

type TrackStereoLevelsListener = (levels: TrackStereoLevelsBatch) => void

type MeteredGraph = { masterNodeId: string; nodes: readonly { id: string }[] }

const silent: TrackStereoLevels = { left: 0, right: 0, clipped: false }

// The track and master meters of the browser renderer: the post-fader levels the core measures for every node of the
// session that plays now, under the track ids the UI uses. The session measures only while someone listens.
export const createPlaybackMeters = (activeGraph: () => MeteredGraph | undefined) => {
  const trackListeners = new Set<TrackStereoLevelsListener>()
  const masterListeners = new Set<MasterStereoLevelsListener>()
  let session: Pick<PortableSession, "onOutputMeters"> | undefined
  let release: (() => void) | undefined
  let levels = new Map<string, TrackStereoLevels>()
  let masterLevels = silent
  let named: { graph: MeteredGraph; ids: ReadonlyMap<bigint, string> } | undefined

  const idsOf = (graph: MeteredGraph) => {
    if (named?.graph !== graph) {
      named = { graph, ids: new Map(graph.nodes.map((node) => [nativeGraphNodeId(node.id), node.id === graph.masterNodeId ? "master" : node.id])) }
    }

    return named.ids
  }

  const emit = (tracks: ReadonlyMap<string, TrackStereoLevels>, master: TrackStereoLevels | undefined) => {
    if (tracks.size > 0) for (const listener of trackListeners) listener(tracks)

    if (master) for (const listener of masterListeners) listener(master)
  }

  const push = (entries: readonly OutputMeterEntry[]) => {
    const graph = activeGraph()

    if (!graph) return
    const ids = idsOf(graph)
    const next = new Map<string, TrackStereoLevels>()
    let master: TrackStereoLevels | undefined

    for (const entry of entries) {
      const id = ids.get(entry.nodeId)

      if (id === undefined) continue
      const entryLevels = { left: entry.left, right: entry.right, clipped: entry.clipped }

      if (id === "master") master = entryLevels
      else next.set(id, entryLevels)
    }

    // A track the graph no longer has reads zero once, then is forgotten.
    const published = new Map(next)

    for (const id of levels.keys()) {
      if (!next.has(id)) published.set(id, silent)
    }

    levels = next

    if (master) masterLevels = master
    emit(published, master)
  }

  const sync = () => {
    const wanted = trackListeners.size + masterListeners.size > 0

    if (wanted && !release) release = session?.onOutputMeters?.(push)
    else if (!wanted && release) {
      release()
      release = undefined
    }
  }

  const reset = () => {
    const zeroed = new Map([...levels.keys()].map((id) => [id, silent] as const))
    levels = new Map()
    masterLevels = silent
    emit(zeroed, silent)
  }

  return {
    subscribeTracks: (listener: TrackStereoLevelsListener) => {
      trackListeners.add(listener)
      sync()

      // A clip is an event, not a state: a listener that joins late must not re-latch a light the user already reset.
      if (levels.size > 0) listener(new Map([...levels].map(([id, entry]) => [id, { ...entry, clipped: false }])))

      return () => {
        trackListeners.delete(listener)
        sync()
      }
    },
    subscribeMaster: (listener: MasterStereoLevelsListener) => {
      masterListeners.add(listener)
      sync()
      listener({ ...masterLevels, clipped: false })

      return () => {
        masterListeners.delete(listener)
        sync()
      }
    },
    // Call after `playback.active` changed: the new session is measured when someone listens, and the old one's levels are gone.
    attach: (next: Pick<PortableSession, "onOutputMeters"> | undefined) => {
      release?.()
      release = undefined
      session = next
      reset()
      sync()
    },
    // The transport stopped or paused: the meters rest at zero until the core measures sound again.
    reset,
  }
}

export type PlaybackMeters = ReturnType<typeof createPlaybackMeters>
