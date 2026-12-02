import {
  compileMidiMappingSourceIndex,
  midiMappingInputRatio,
  type MidiMappingNoteEvent,
  type MidiMappingSourceEvent,
  type ProjectMidiMapping,
} from '@daw-browser/shared'
import type { LiveProcessorControl, LiveVstParameterSink, LiveProcessorControlRequest, LiveProcessorParameterValue } from '~/lib/live-processor-control'
import type { MidiInputEvent } from '~/lib/midi/midi-input'
import { mappedAutomationTargetKey, resolveMappedParameter, sweptValue, toggledValue, type MappedParameter } from '~/lib/midi/project-midi-mapping-target'

// A mapped parameter's move in its own unit, as the controller set it, named by the automation target it takes over.
export type MappedMove = {
  targetKey: string
  target: ProjectMidiMapping['target']
  parameter: MappedParameter
  value: number
}

type ProjectMidiMappingRouterOptions = {
  control: () => Pick<LiveProcessorControl, 'preview'> | undefined
  // The desktop host's queue for VST3 parameters; undefined where the engine cannot play a VST3, which leaves those mappings inert.
  vst?: () => LiveVstParameterSink | undefined
  // Every move of every mapped parameter, whether or not a session is there to sound it. `immediate` is a note's discrete toggle.
  moved?: (move: MappedMove, details: { immediate: boolean }) => void
}

type ResolvedMapping = ProjectMidiMapping & { parameter: MappedParameter }

type PendingValue = LiveProcessorParameterValue & { instanceId: string; vstParameterId?: number; retried?: true }

const sourceEventOf = (event: MidiInputEvent): MidiMappingSourceEvent | MidiMappingNoteEvent | undefined => {
  switch (event.kind) {
    case 'control-change': return { kind: 'cc', controller: event.controller, channel: event.channel, value: event.value }
    case 'pitch-bend': return { kind: 'pitch-bend', channel: event.channel, value: event.value }
    case 'channel-pressure': return { kind: 'channel-pressure', channel: event.channel, value: event.pressure }
    case 'poly-pressure': return { kind: 'poly-pressure', channel: event.channel, pitch: event.note, value: event.pressure }
    // Only a sounding note-on is a trigger: a note-on at velocity 0 is a note-off.
    case 'note-on': return event.velocity > 0 ? { kind: 'note', channel: event.channel, pitch: event.note } : undefined
    case 'note-off': return undefined
  }
}

// One request per instance, sent one at a time. A request holds one value per declared parameter, so it stays inside what
// each engine takes in one batch: 64 per processor and 32 per instrument against the native 256 events
// (DAW_AUDIO_CORE_MAX_PROCESSOR_EVENTS, DAW_AUDIO_CORE_MAX_INSTRUMENT_EVENTS) and the portable 256.
const requestsOf = (batch: readonly PendingValue[]): LiveProcessorControlRequest[] => (
  [...Map.groupBy(batch, (entry) => entry.instanceId)].map(([instanceId, entries]) => ({
    instanceId,
    values: entries.map(({ parameterId, value }) => ({ parameterId, value })),
  }))
)

// Matches incoming MIDI against the project's mappings and moves the mapped parameters on the live parameter path.
// A mapping whose target the engine in use cannot move does nothing.
export const createProjectMidiMappingRouter = (options: ProjectMidiMappingRouterOptions) => {
  let index = compileMidiMappingSourceIndex<ResolvedMapping>([])
  // Mapping IDs whose note toggle is at Max; a mapping is at Min until its first note-on.
  const high = new Set<string>()
  // The newest value per target parameter. Values arriving while a request is in flight replace each other here, so a burst
  // costs one request after the one in flight and the session's live queue never holds more than one request.
  const pending = new Map<string, PendingValue>()
  let delivering = false
  // Bumped when the mappings change: a value read before that belongs to a mapping that no longer exists.
  let generation = 0

  const deliver = async () => {
    if (delivering) return
    delivering = true

    try {
      while (pending.size > 0) {
        const batch = [...pending.values()]
        const batchGeneration = generation
        pending.clear()
        const control = options.control()
        const vst = options.vst?.()
        const vstValues = batch.filter((entry) => entry.vstParameterId !== undefined)

        await Promise.all(vstValues.map(async ({ instanceId, vstParameterId, value }) => {
          if (!vst || vstParameterId === undefined || batchGeneration !== generation) return

          if (await vst.enqueue({ instanceId, id: vstParameterId, value }) === 'rejected') console.error('[midi-mapping] a mapped VST3 parameter was not delivered')
        }))

        if (!control) continue

        for (const request of requestsOf(batch.filter((entry) => entry.vstParameterId === undefined))) {
          if (batchGeneration !== generation) break

          try {
            const result = await control.preview(request)

            // A stale or failed bridge delivery is owed once more with whatever is newest; another refusal has nothing owed.
            if (!result.accepted && (result.reason === 'stale' || result.reason === 'bridge-error')) {
              for (const entry of batch.filter((candidate) => candidate.instanceId === request.instanceId && candidate.vstParameterId === undefined)) {
                const key = `${entry.instanceId}\u0000${entry.parameterId}`

                if (entry.retried) console.error(`[midi-mapping] a mapped parameter was refused: ${result.reason}`, result.error)
                else if (!pending.has(key) && batchGeneration === generation) pending.set(key, { ...entry, retried: true })
              }
            }
          } catch (error) {
            console.error('[midi-mapping] a mapped parameter could not be delivered', error)
          }
        }
      }
    } finally {
      delivering = false
    }
  }

  const queue = ({ instanceId, parameterId, vstParameterId }: MappedParameter, value: number) => {
    const key = `${instanceId}\u0000${parameterId}`
    // Reinserting keeps the order of distinct targets the order their newest values arrived in.
    pending.delete(key)
    pending.set(key, { instanceId, parameterId, value, vstParameterId })
  }

  const clearToggles = () => high.clear()

  return {
    // Replacing the set ends every note toggle: a toggle belongs to the mapping it was counted for.
    setMappings: (mappings: readonly ProjectMidiMapping[]) => {
      clearToggles()
      generation++
      pending.clear()
      index = compileMidiMappingSourceIndex(mappings.flatMap((mapping) => {
        const parameter = resolveMappedParameter(mapping.target)

        return parameter ? [{ ...mapping, parameter }] : []
      }))
    },
    receive: (event: MidiInputEvent) => {
      const source = sourceEventOf(event)

      if (!source) return

      for (const mapping of index.match(source)) {
        // A VST3 parameter only moves through the desktop host's queue; without one it is not held, toggled or saved either.
        if (mapping.parameter.vstParameterId !== undefined && !options.vst?.()) continue
        const immediate = source.kind === 'note'
        let value: number

        if (source.kind === 'note') {
          const next = !high.has(mapping.id)

          if (next) high.add(mapping.id)
          else high.delete(mapping.id)
          value = toggledValue(mapping, mapping.parameter, next)
        } else {
          value = sweptValue(mapping, mapping.parameter, midiMappingInputRatio(source))
        }

        queue(mapping.parameter, mapping.parameter.toLive(value))
        options.moved?.({ targetKey: mappedAutomationTargetKey(mapping.target), target: mapping.target, parameter: mapping.parameter, value }, { immediate })
      }

      void deliver()
    },
    clearToggles,
  }
}
