import { expect, spyOn, test } from 'bun:test'
import { createNativeLiveMidi, type NativeLiveMidiNoteHandle } from './native-live-midi'

const decode = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  return Array.from({ length: view.getUint32(0, true) }, (_, index) => {
    const offset = 4 + index * 48

    return {
      noteId: Number(view.getBigUint64(offset + 8, true)),
      kind: view.getUint32(offset + 32, true),
      frameOffset: view.getUint32(offset + 28, true),
      value: view.getFloat32(offset + 44, true),
    }
  })
}

const fixture = (options: { fail?: 'throws' | 'refuses' } = {}) => {
  const queued: Array<ReturnType<typeof decode>[number]> = []

  const live = createNativeLiveMidi({
    bridge: {
      session: {
        queueInstrumentEvents: async (bytes: Uint8Array) => {
          if (options.fail === 'throws') throw new Error('queue rejected: internal detail')

          if (options.fail === 'refuses') return { ok: false as const, kind: 'unavailable' as const, error: 'host refused the event: internal detail' }
          queued.push(...decode(bytes))

          return { ok: true as const }
        },
      },
    },
    state: () => ({
      hostLost: false, livePreviewActive: true, sampleRate: 48_000, transportEpoch: 1, preparedTracks: undefined, preparedNodes: undefined,
    }),
    observeControl: <T>(operation: Promise<T>) => operation,
    ensureLivePreview: async () => 'started',
    transportFrameAt: () => undefined,
  })

  return { live, queued }
}

test('live wheel and bend reach the native host as event kinds 6 to 9, for the instrument (note 0) or for one note', async () => {
  const { live, queued } = fixture()
  const note: NativeLiveMidiNoteHandle = { backend: 'native', trackId: 'synth', pitch: 60, noteId: 5 }
  live.sendExpression({ trackId: 'synth', kind: 'pitch-bend', value: -0.5 })
  live.sendExpression({ trackId: 'synth', kind: 'mod-wheel', value: 0.25 })
  live.sendExpression({ trackId: 'synth', kind: 'pressure', value: 0.75, note })
  live.sendExpression({ trackId: 'synth', kind: 'slide', value: 1, note })
  await Bun.sleep(0)
  await Bun.sleep(0)

  expect(queued.map((event) => [event.kind, event.noteId, event.value])).toEqual([
    [6, 0, -0.5],
    [7, 0, 0.25],
    [8, 5, 0.75],
    [9, 5, 1],
  ])
})

test('a live note id lies above every arrangement note id', async () => {
  const { live } = fixture()
  const handle = live.startNote({ trackId: 'synth', pitch: 60, velocity: 1 })

  // An arrangement note id is a 32-bit hash.
  expect(handle?.noteId).toBeGreaterThan(0xffff_ffff)
})

test('live expression out of its range is dropped', async () => {
  const { live, queued } = fixture()
  live.sendExpression({ trackId: 'synth', kind: 'pitch-bend', value: 1.5 })
  live.sendExpression({ trackId: 'synth', kind: 'mod-wheel', value: -0.5 })
  await Bun.sleep(0)

  expect(queued).toEqual([])
})

for (const fail of ['throws', 'refuses'] as const) {
  test(`a live event the host ${fail === 'throws' ? 'fails on' : 'refuses'} is dropped without stopping playback`, async () => {
    const logged = spyOn(console, 'error').mockImplementation(() => undefined)
    const { live, queued } = fixture({ fail })
    live.sendExpression({ trackId: 'synth', kind: 'pitch-bend', value: 0.5 })
    await Bun.sleep(0)
    await Bun.sleep(0)

    expect({ logged: logged.mock.calls.length, queued }).toEqual({ logged: 1, queued: [] })
    logged.mockRestore()
  })
}
