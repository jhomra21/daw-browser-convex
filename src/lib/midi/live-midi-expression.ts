import type { PortableExpressionKind } from '@daw-browser/audio-engine/portable-frame-scheduling'
import type { MidiInputEvent } from './midi-input'

const MOD_WHEEL_CC = 1
const SLIDE_CC = 74

// What a member channel keeps for its next note.
const memberKinds: readonly PortableExpressionKind[] = ['pitch-bend', 'pressure', 'slide']

type LiveExpression = {
  kind: PortableExpressionKind
  value: number
  // The whole instrument, the notes held on a channel, or the notes of one pitch held on a channel.
  scope: { kind: 'instrument' } | { kind: 'channel'; channel: number } | { kind: 'pitch'; channel: number; note: number }
}

/**
 * What a hardware event moves on the synth. Channel 1 is the instrument's own channel; on a member channel (2 to 16, MPE) a
 * bend, pressure or slide (CC 74) moves the notes held on that channel, as in a clip. The mod wheel (CC 1) always moves the
 * instrument, and poly pressure the notes of its pitch.
 */
export const liveExpressionOf = (event: MidiInputEvent): LiveExpression | undefined => {
  const scope: LiveExpression['scope'] = event.channel >= 2 ? { kind: 'channel', channel: event.channel } : { kind: 'instrument' }

  switch (event.kind) {
    case 'pitch-bend': return { kind: 'pitch-bend', value: event.value, scope }
    case 'channel-pressure': return { kind: 'pressure', value: event.pressure, scope }
    case 'poly-pressure': return { kind: 'pressure', value: event.pressure, scope: { kind: 'pitch', channel: event.channel, note: event.note } }
    case 'control-change':
      if (event.controller === MOD_WHEEL_CC) return { kind: 'mod-wheel', value: event.value, scope: { kind: 'instrument' } }

      return event.controller === SLIDE_CC ? { kind: 'slide', value: event.value, scope } : undefined
    default: return undefined
  }
}

type LiveExpressionRoute<Handle> = {
  // The router's notes that source holds on the channel, or at one pitch.
  held: (sourceId: string, channel: number, note?: number) => readonly { id: number }[]
  // The backend note a router note sounds as; undefined for an arpeggiated key, whose notes are the pattern's steps.
  backendHandle: (sourceId: number) => Handle | undefined
  trackId: () => string | undefined
  // `when` is the event's audio time, for the portable host; the native host plays it at once.
  send: (expression: { trackId: string; kind: PortableExpressionKind; value: number; handle?: Handle; when?: number }) => void
}

const memberKey = (sourceId: string, channel: number, kind: PortableExpressionKind) => `${sourceId}\u0000${channel}\u0000${kind}`

/**
 * Sends hardware expression to the backend: once for the instrument, or once for each backend note it moves. A member
 * channel's bend, pressure and slide usually arrive before its note, so they are kept until the note starts, which takes
 * them, and dropped when the note ends.
 */
export const createLiveMidiExpression = <Handle>(route: LiveExpressionRoute<Handle>) => {
  const channelValues = new Map<string, number>()

  return {
    receive: (event: MidiInputEvent, when?: number) => {
      const expression = liveExpressionOf(event)
      const trackId = route.trackId()

      if (!expression || trackId === undefined) return
      const { kind, value, scope } = expression

      if (scope.kind === 'instrument') {
        route.send({ trackId, kind, value, when })

        return
      }

      if (scope.kind === 'channel') channelValues.set(memberKey(event.sourceId, scope.channel, kind), value)

      for (const note of route.held(event.sourceId, scope.channel, scope.kind === 'pitch' ? scope.note : undefined)) {
        const handle = route.backendHandle(note.id)

        if (handle !== undefined) route.send({ trackId, kind, value, handle, when })
      }
    },
    noteStarted: (sourceId: string, channel: number, handle: Handle) => {
      const trackId = route.trackId()

      if (channel < 2 || trackId === undefined) return

      for (const kind of memberKinds) {
        const value = channelValues.get(memberKey(sourceId, channel, kind))

        if (value !== undefined) route.send({ trackId, kind, value, handle })
      }
    },
    noteReleased: (sourceId: string, channel: number) => {
      if (route.held(sourceId, channel).length > 0) return

      for (const kind of memberKinds) channelValues.delete(memberKey(sourceId, channel, kind))
    },
    reset: () => channelValues.clear(),
  }
}
