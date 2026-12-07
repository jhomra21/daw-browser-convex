import { createSignal, type Accessor } from 'solid-js'
import { convexApi, convexClient } from '~/lib/convex'
import { saveMappedMove } from './mapped-processor-save'
import { useMidiAccess } from '~/context/midi-access'
import { createMidiMapMode, type CloudMappingView } from '~/hooks/create-midi-map-mode'
import { useTimelineMappedMoves } from '~/hooks/useTimelineMappedMoves'
import { createProjectControlClient } from '~/lib/project-control-client'
import type { HistoryEntry } from '~/lib/undo/types'
import type { TrackEdit } from '~/hooks/useTimelineHistory'

type Options = {
  projectId: Accessor<string>
  userId: Accessor<string>
  notify: (title: string, message: string) => void
  // A cloud project's live data, which tells the Mapping Browser a collaborator changed a mapping or its target.
  cloudView: Accessor<CloudMappingView | undefined>
}

// What the timeline builds after this hook: history and the automation lanes need the hook's signals first, and the hook needs
// them back for the edits and moves it makes.
type Collaborators = {
  pushHistory: (entry: HistoryEntry) => void
  trackEdit: TrackEdit
  overrideTarget: (targetKey: string) => void
  masterVolume: { commitVolume: (volume: number) => void }
  setTrackVolume: (trackId: string, volume: number, options?: { undoable?: false }) => void
  tracks: Accessor<readonly { id: string }[]>
  heldLaneValues: () => ReadonlyMap<string, number>
}

// The timeline's project-wide MIDI mapping: Map Mode and its browser, the controllers' moves of mapped parameters, and the
// values those moves hold over the project.
export const createTimelineMidiMapping = (options: Options) => {
  const [replays, setReplays] = createSignal(0)
  const [values, setValues] = createSignal<ReadonlyMap<string, number>>(new Map())
  let collaborators: Collaborators | undefined

  const map = createMidiMapMode({
    projectId: options.projectId,
    userId: options.userId,
    midi: useMidiAccess(),
    pushHistory: (entry) => collaborators?.pushHistory(entry),
    trackEdit: (edit) => collaborators?.trackEdit(edit) ?? edit,
    replays,
    cloudView: options.cloudView,
  })

  const moves = useTimelineMappedMoves({
    show: setValues,
    overrideTarget: (targetKey) => collaborators?.overrideTarget(targetKey),
    // A fader saves through its own commit path.
    saveVolume: ({ target, value }) => {
      if (!collaborators) return

      if ('master' in target) collaborators.masterVolume.commitVolume(value)
      else if (collaborators.tracks().some((track) => track.id === target.trackId)) collaborators.setTrackVolume(target.trackId, value, { undoable: false })
    },
    // Every other target is saved to its processor through project control, without an undo entry.
    saveProcessor: (move) => saveMappedMove(
      createProjectControlClient({ projectId: options.projectId(), userId: options.userId(), convexClient, convexApi }),
      options.projectId(),
      move,
    ),
    notify: options.notify,
  })

  return {
    map,
    values,
    // What the controllers hold over the lanes they have overridden, which playback keeps sounding.
    heldValues: () => collaborators?.heldLaneValues() ?? new Map(),
    move: moves.move,
    cancel: moves.cancel,
    // An undo or redo replayed a mapping edit.
    replayed: () => setReplays((count) => count + 1),
    bind: (next: Collaborators) => { collaborators = next },
  }
}
