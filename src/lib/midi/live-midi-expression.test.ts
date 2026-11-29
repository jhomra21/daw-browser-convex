import { expect, test } from 'bun:test'
import { createLiveMidiExpression } from './live-midi-expression'
import { createLiveMidiRouter } from './live-midi-router'
import type { MidiInputEvent } from './midi-input'

// The router and the expression routing the overlay builds, with the backend as strings: a note's backend handle is "note:<id>".
const rig = (trackId: string | null = 'synth') => {
  const sent: Array<{ trackId: string; kind: string; value: number; handle?: string; when?: number }> = []
  const arpeggiated = new Set<number>()
  const channels = new Map<number, { sourceId: string; channel: number }>()
  let nextId = 1

  const expression = createLiveMidiExpression<string>({
    held: (sourceId, channel, note) => router.held(sourceId, channel, note),
    backendHandle: (id) => arpeggiated.has(id) ? undefined : `note:${id}`,
    trackId: () => trackId ?? undefined,
    send: (event) => sent.push(event),
  })

  const router = createLiveMidiRouter({
    acceptsChannel: () => true,
    startNote: (event) => {
      const id = nextId++
      channels.set(id, { sourceId: event.sourceId, channel: event.channel })
      expression.noteStarted(event.sourceId, event.channel, `note:${id}`)

      return { id }
    },
    releaseNote: (handle) => {
      const note = channels.get(handle.id)
      channels.delete(handle.id)

      if (note) expression.noteReleased(note.sourceId, note.channel)
    },
    applyExpression: (event) => expression.receive(event, 7),
  })

  return { router, sent, arpeggiated }
}

const base = { sourceId: 'keys', timeStamp: 1 }
const noteOn = (channel: number, note: number): MidiInputEvent => ({ ...base, channel, kind: 'note-on', note, velocity: 0.8 })
const noteOff = (channel: number, note: number): MidiInputEvent => ({ ...base, channel, kind: 'note-off', note, velocity: 0 })
const bend = (channel: number, value: number): MidiInputEvent => ({ ...base, channel, kind: 'pitch-bend', value })

test('a channel 1 bend, mod wheel (CC 1), channel pressure and slide (CC 74) move the whole instrument at the event time', () => {
  const { router, sent } = rig()
  router.receive(bend(1, 0.5))
  router.receive({ ...base, channel: 1, kind: 'control-change', controller: 1, value: 0.25 })
  router.receive({ ...base, channel: 1, kind: 'channel-pressure', pressure: 0.75 })
  router.receive({ ...base, channel: 1, kind: 'control-change', controller: 74, value: 1 })
  router.receive({ ...base, channel: 1, kind: 'control-change', controller: 7, value: 1 })

  expect(sent).toEqual([
    { trackId: 'synth', kind: 'pitch-bend', value: 0.5, when: 7 },
    { trackId: 'synth', kind: 'mod-wheel', value: 0.25, when: 7 },
    { trackId: 'synth', kind: 'pressure', value: 0.75, when: 7 },
    { trackId: 'synth', kind: 'slide', value: 1, when: 7 },
  ])
})

test('a member channel moves only the notes held on it, each through its own backend handle', () => {
  const { router, sent } = rig()
  router.receive(noteOn(2, 60))
  router.receive(noteOn(3, 64))
  router.receive(bend(2, -0.5))
  router.receive({ ...base, channel: 3, kind: 'control-change', controller: 74, value: 0.5 })

  expect(sent).toEqual([
    { trackId: 'synth', kind: 'pitch-bend', value: -0.5, handle: 'note:1', when: 7 },
    { trackId: 'synth', kind: 'slide', value: 0.5, handle: 'note:2', when: 7 },
  ])
})

test('the mod wheel stays instrument-wide on a member channel, and poly pressure moves the notes of its pitch', () => {
  const { router, sent } = rig()
  router.receive(noteOn(1, 60))
  router.receive(noteOn(1, 64))
  router.receive({ ...base, channel: 5, kind: 'control-change', controller: 1, value: 0.4 })
  router.receive({ ...base, channel: 1, kind: 'poly-pressure', note: 64, pressure: 0.9 })

  expect(sent).toEqual([
    { trackId: 'synth', kind: 'mod-wheel', value: 0.4, when: 7 },
    { trackId: 'synth', kind: 'pressure', value: 0.9, handle: 'note:2', when: 7 },
  ])
})

test('a bend that arrives before its member channel note bends that note from its start, and not the next note on the channel', () => {
  const { router, sent } = rig()
  router.receive(bend(2, 0.75))
  expect(sent).toEqual([])
  router.receive(noteOn(2, 60))
  expect(sent).toEqual([{ trackId: 'synth', kind: 'pitch-bend', value: 0.75, handle: 'note:1' }])

  router.receive(noteOff(2, 60))
  router.receive(noteOn(2, 62))
  expect(sent).toHaveLength(1)
})

test('an arpeggiated key has no note of its own to move, and no target track drops the event', () => {
  const arp = rig()
  arp.router.receive(noteOn(2, 60))
  arp.arpeggiated.add(1)
  arp.router.receive(bend(2, 0.5))
  expect(arp.sent).toEqual([])

  const none = rig(null)
  none.router.receive(bend(1, 0.5))
  expect(none.sent).toEqual([])
})
