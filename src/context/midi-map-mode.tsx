import { createContext, useContext } from 'solid-js'
import type { MidiMapMode } from '~/hooks/create-midi-map-mode'

// Outside a Timeline (and before one mounts) Map Mode is off and picks nothing, so controls behave as they always did.
const inactiveMidiMapMode: MidiMapMode = {
  active: () => false,
  toggle: () => undefined,
  selected: () => undefined,
  anchor: () => undefined,
  setAnchor: () => undefined,
  select: () => false,
  rows: () => [],
  error: () => undefined,
  setRange: async () => undefined,
  remove: async () => undefined,
  refresh: async () => undefined,
}

export const MidiMapModeContext = createContext<MidiMapMode>(inactiveMidiMapMode)

export const useMidiMapMode = () => useContext(MidiMapModeContext)
