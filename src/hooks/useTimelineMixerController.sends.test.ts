import { expect, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { createSignal } from 'solid-js'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'
import { createUndoManager } from '~/lib/undo/manager'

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
// - a send preview cancels a pending output change                             -> output-survives-send
// - flushing pending writes saves an older send value last                     -> latest-send-wins
// - dragging a send through 0 turns a pre-fx send into post-fader              -> tap-survives-zero
// - separate gestures within the merge window become one undo entry            -> one-entry-per-gesture
// - an output edit within the debounce drops a queued send's undo entry         -> output-keeps-send-entry
// - an output edit after a send reuses the baseline from before the send         -> send-ends-output-run
const sourceId = 'track:source'
const returnA = 'track:return-a'
const returnB = 'track:return-b'
const groupId = 'track:group'

const tracks = (sends: Track['sends'] = []): Track[] => [
  { id: sourceId, name: 'Source', volume: 0.8, clips: [], channelRole: 'track', sends },
  { id: returnA, name: 'A', volume: 0.8, clips: [], channelRole: 'return' },
  { id: returnB, name: 'B', volume: 0.8, clips: [], channelRole: 'return' },
  { id: groupId, name: 'Group', volume: 0.8, clips: [], channelRole: 'group' },
]

const open = async (sends: Track['sends'] = []) => {
  const projectId = `project:send-knob-${crypto.randomUUID()}`
  const repository = createLocalTimelineRepository(projectId)
  const [currentProjectId, setProjectId] = createSignal(projectId)
  const manager = createUndoManager({})

  for (const [index, track] of tracks().entries()) {
    await repository.createTrack({ id: track.id, index, channelRole: track.channelRole })
  }

  if (sends?.length) await repository.updateTrack({ trackId: sourceId, sends })

  const restoreWindow = installHermeticWindow({ clearTimeout, setTimeout })
  const history: HistoryEntry[] = []
  let dispose: () => void = () => undefined

  const controller = createRoot((cleanup) => {
    dispose = cleanup

    return useTimelineMixerController({
      projectId: currentProjectId,
      userId: () => '',
      syncMix: () => false,
      tracks: () => tracks(sends),
      localMix: { byTrackId: () => ({}), apply: () => undefined, persist: () => undefined },
      optimisticTrackIds: () => new Set(),
      canWriteTrack: () => true,
      pushHistory: (entry, mergeKey, mergeWindowMs) => {
        history.push(entry)
        manager.push(entry, mergeKey, mergeWindowMs)
      },
      serverTrackState: () => null,
    })
  })

  await Bun.sleep(0)

  return {
    controller,
    history,
    manager,
    leaveProject: () => setProjectId(`project:elsewhere-${crypto.randomUUID()}`),
    saved: async () => (await repository.loadSnapshot()).tracks.find((track) => track.id === sourceId)?.sends,
    savedOutput: async () => (await repository.loadSnapshot()).tracks.find((track) => track.id === sourceId)?.outputTargetId,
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
    controller.cancelTrackSendAmount(sourceId)
    flushChain()
    expect(controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([{ targetId: returnA, amount: 0.5 }])

    await Bun.sleep(200)
    expect(history).toEqual([])
    expect(await world.saved()).toEqual([{ targetId: returnA, amount: 0.5 }])
  } finally {
    world.close()
  }
})

test('a send preview and commit keep a pending output change of the same track', async () => {
  const world = await open()

  try {
    const { controller } = world

    controller.updateTrackOutputTargetId(sourceId, groupId)
    controller.previewTrackSendAmount(sourceId, returnA, 0.5)
    controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await Bun.sleep(200)
    expect(await world.savedOutput()).toBe(groupId)
    expect(await world.saved()).toEqual([{ targetId: returnA, amount: 0.5 }])
  } finally {
    world.close()
  }
})

test('flushing pending send writes saves the latest amount of every send', async () => {
  const world = await open()

  try {
    const { controller } = world

    controller.updateTrackSendAmount(sourceId, returnA, 0.1)
    controller.updateTrackSendAmount(sourceId, returnB, 0.2)
    controller.updateTrackSendAmount(sourceId, returnA, 0.3)
    world.leaveProject()
    await Bun.sleep(100)
    expect(await world.saved()).toEqual([{ targetId: returnA, amount: 0.3 }, { targetId: returnB, amount: 0.2 }])
  } finally {
    world.close()
  }
})

test('dragging a send through zero and back keeps the tap it started with', async () => {
  const world = await open([{ targetId: returnA, amount: 0.5, tap: 'pre-fx' }])

  try {
    const { controller } = world

    for (const amount of [0.2, 0, 0.3]) controller.previewTrackSendAmount(sourceId, returnA, amount)
    controller.updateTrackSendAmount(sourceId, returnA, 0.3)
    await Bun.sleep(200)
    expect(await world.saved()).toEqual([{ targetId: returnA, amount: 0.3, tap: 'pre-fx' }])
  } finally {
    world.close()
  }
})

test('separate send gestures in quick succession each make an undo entry', async () => {
  const world = await open()

  try {
    const { controller, manager } = world

    for (const [targetId, amount] of [[returnA, 0.5], [returnB, 0.4], [returnA, 0.8]] as const) {
      controller.updateTrackSendAmount(sourceId, targetId, amount)
      await Bun.sleep(200)
    }

    expect(manager.snapshot().undo).toHaveLength(3)
  } finally {
    world.close()
  }
})

test('an output edit after a send does not take the baseline from before the send', async () => {
  const world = await open()

  try {
    const { controller, history } = world

    controller.updateTrackOutputTargetId(sourceId, groupId)
    controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    controller.updateTrackOutputTargetId(sourceId, undefined)
    await Bun.sleep(200)

    const lasts = history.map((entry) => {
      if (entry.type !== 'track-routing') throw new Error('Expected a track-routing entry.')

      return [entry.data.from.outputTargetRef, entry.data.from.sends.length, entry.data.to.outputTargetRef, entry.data.to.sends.length]
    })

    expect(lasts).toEqual([[undefined, 0, groupId, 0], [groupId, 0, groupId, 1], [groupId, 1, undefined, 1]])
  } finally {
    world.close()
  }
})

test('an output change within the debounce of a send keeps the send undo entry', async () => {
  const world = await open()

  try {
    const { controller, manager } = world

    controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    controller.updateTrackOutputTargetId(sourceId, groupId)
    await Bun.sleep(200)
    expect(manager.snapshot().undo).toHaveLength(2)
  } finally {
    world.close()
  }
})
