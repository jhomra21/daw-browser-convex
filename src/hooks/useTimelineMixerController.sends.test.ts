import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'

import { createLocalTimelineRepository } from '~/lib/timeline-repository/local-timeline-repository'
import { installHermeticWindow } from '~/lib/test/hermetic-browser-environment'
import type { HistoryEntry } from '~/lib/undo/types'
import type { Track } from '@daw-browser/timeline-core/types'
import { useTimelineMixerController } from './useTimelineMixerController'

// How a send knob gesture could fail to be one undoable write of one send
// - every preview tick pushes an undo entry, or the commit pushes none        -> one-entry-per-gesture
// - the undo entry's "from" is the previewed value, so undo does nothing       -> from-is-the-value-before-the-gesture
// - writing one send drops or rewrites another send of the track               -> other-sends-untouched
// - an amount at or under 0.0001 stays as a silent send                        -> reset-removes-the-send
// - a cancelled gesture leaves the previewed amount or a history entry behind  -> cancel-restores
const sourceId = 'track:source'
const returnA = 'track:return-a'
const returnB = 'track:return-b'

const tracks = (): Track[] => [
  { id: sourceId, name: 'Source', volume: 0.8, clips: [], channelRole: 'track' },
  { id: returnA, name: 'A', volume: 0.8, clips: [], channelRole: 'return' },
  { id: returnB, name: 'B', volume: 0.8, clips: [], channelRole: 'return' },
]

const open = async () => {
  const projectId = `project:send-knob-${crypto.randomUUID()}`
  const repository = createLocalTimelineRepository(projectId)

  for (const [index, track] of tracks().entries()) {
    await repository.createTrack({ id: track.id, index })
    await repository.updateTrack({ trackId: track.id, channelRole: track.channelRole })
  }

  const restoreWindow = installHermeticWindow({ clearTimeout, setTimeout })
  const history: HistoryEntry[] = []
  let dispose: () => void = () => undefined

  const controller = createRoot((cleanup) => {
    dispose = cleanup

    return useTimelineMixerController({
      projectId: () => projectId,
      userId: () => '',
      syncMix: () => false,
      tracks,
      localMix: { byTrackId: () => ({}), apply: () => undefined, persist: () => undefined },
      optimisticTrackIds: () => new Set(),
      canWriteTrack: () => true,
      pushHistory: (entry) => { history.push(entry) },
      serverTrackState: () => null,
    })
  })

  await Bun.sleep(0)

  return {
    controller,
    history,
    saved: async () => (await repository.loadSnapshot()).tracks.find((track) => track.id === sourceId)?.sends,
    close: () => { dispose(); restoreWindow() },
  }
}

const sendsOf = (entry: HistoryEntry | undefined, side: 'from' | 'to') => {
  if (entry?.type !== 'track-routing') throw new Error('Expected a track-routing entry.')

  return entry.data[side].sends.map((send) => [send.targetTrackRef, send.amount])
}

test('a send gesture previews while it lasts and commits one undo entry that undoes to the amount before it', async () => {
  const world = await open()

  try {
    const { controller, history } = world

    for (const amount of [0.1, 0.4, 0.7]) controller.previewTrackSendAmount(sourceId, returnA, amount)
    expect(history).toHaveLength(0)
    flushChain()
    expect(controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([{ targetId: returnA, amount: 0.7 }])

    controller.updateTrackSendAmount(sourceId, returnA, 0.7)
    await Bun.sleep(200)
    expect(history).toHaveLength(1)
    expect(history[0]?.type).toBe('track-routing')
    expect(sendsOf(history[0], 'from')).toEqual([])
    expect(sendsOf(history[0], 'to')).toEqual([[returnA, 0.7]])
    expect(await world.saved()).toEqual([{ targetId: returnA, amount: 0.7 }])

    for (const amount of [0.2, 0.3]) controller.previewTrackSendAmount(sourceId, returnB, amount)
    controller.updateTrackSendAmount(sourceId, returnB, 0.3)
    await Bun.sleep(200)
    expect(history).toHaveLength(2)
    expect(sendsOf(history[1], 'from')).toEqual([[returnA, 0.7]])
    expect(sendsOf(history[1], 'to')).toEqual([[returnA, 0.7], [returnB, 0.3]])
    expect(await world.saved()).toEqual([{ targetId: returnA, amount: 0.7 }, { targetId: returnB, amount: 0.3 }])
  } finally {
    world.close()
  }
})

test('a double-click reset commits one entry that removes the send and leaves the others', async () => {
  const world = await open()

  try {
    const { controller, history } = world

    controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    controller.updateTrackSendAmount(sourceId, returnB, 0.25)
    await Bun.sleep(200)
    history.length = 0

    controller.updateTrackSendAmount(sourceId, returnA, 0)
    await Bun.sleep(200)
    expect(history).toHaveLength(1)
    expect(sendsOf(history[0], 'from')).toEqual([[returnA, 0.5], [returnB, 0.25]])
    expect(sendsOf(history[0], 'to')).toEqual([[returnB, 0.25]])
    expect(await world.saved()).toEqual([{ targetId: returnB, amount: 0.25 }])
  } finally {
    world.close()
  }
})

test('a cancelled gesture restores the amount before it and records nothing', async () => {
  const world = await open()

  try {
    const { controller, history } = world

    controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await Bun.sleep(200)
    history.length = 0

    controller.previewTrackSendAmount(sourceId, returnA, 0.9)
    controller.cancelTrackSendAmount(sourceId, returnA)
    flushChain()
    expect(controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([{ targetId: returnA, amount: 0.5 }])

    await Bun.sleep(200)
    expect(history).toEqual([])
    expect(await world.saved()).toEqual([{ targetId: returnA, amount: 0.5 }])
  } finally {
    world.close()
  }
})
