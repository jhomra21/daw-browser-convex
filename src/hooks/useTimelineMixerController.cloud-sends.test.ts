import { expect, spyOn, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { createSignal } from 'solid-js'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'

import * as publishers from '~/lib/shared-outbox-publishers'
import { installHermeticWindow } from '~/lib/test/hermetic-browser-environment'
import { createUndoManager } from '~/lib/undo/manager'
import type { Track } from '@daw-browser/timeline-core/types'
import type { HistoryEntry } from '~/lib/undo/types'
import type { ServerTrackState } from './timeline-mixer-controller-types'
import { useTimelineMixerController } from './useTimelineMixerController'

// How a cloud send write could fail
// - cancelling the track's routing write leaves a send write behind            -> cancel-clears-sends
// - a send write cancels or replaces a pending output change                   -> output-survives-send
// - separate gestures within the merge window become one undo entry          -> one-entry-per-gesture
// - the overlay of a send stays until the whole routing matches the server     -> overlay-clears-per-send
// - undoing one send cancels another send's pending write                      -> cancel-only-that-send
// - undoing a send stages the historical routing over a collaborator's send    -> stage-only-that-send
// - resetting the only send to zero shows no pending state                     -> reset-only-send
// - a send added by a collaborator mid-drag lands in the gesture's undo entry     -> history-covers-one-send
// - an amount edit writes the cached tap over a collaborator's newer one          -> amount-edit-sends-no-tap
const sourceId = 'source'
const returnA = 'return-a'
const returnB = 'return-b'
const groupId = 'group'

const tracksWith = (sends: Track['sends'] = []): Track[] => [
  { id: sourceId, name: 'Source', volume: 0.8, clips: [], channelRole: 'track', sends },
  { id: returnA, name: 'A', volume: 0.8, clips: [], channelRole: 'return' },
  { id: returnB, name: 'B', volume: 0.8, clips: [], channelRole: 'return' },
  { id: groupId, name: 'Group', volume: 0.8, clips: [], channelRole: 'group' },
]

const serverState = (sends: Array<{ targetId: string; amount: number }>): ServerTrackState => ({
  serverVolumes: new Map(),
  serverMuted: new Map(),
  serverSoloed: new Map(),
  serverRouting: new Map([[sourceId, { sends, outputTargetId: undefined }]]),
})

const open = async (sends: Track['sends'] = []) => {
  const [currentSends, setSends] = createSignal(sends)
  const history: HistoryEntry[] = []
  const published: Array<{ kind: string; payload: unknown }> = []

  const publish = spyOn(publishers, 'publishDurableSharedTimelineOperation').mockImplementation(async (input) => {
    published.push({ kind: input.operation.kind, payload: input.operation.payload })

    return { status: 'applied' }
  })

  const restoreWindow = installHermeticWindow({ clearTimeout, setTimeout })
  const [server, setServer] = createSignal<ServerTrackState | null>(serverState(sends ?? []))
  const manager = createUndoManager({})
  let dispose: () => void = () => undefined

  const controller = createRoot((cleanup) => {
    dispose = cleanup

    return useTimelineMixerController({
      projectId: () => 'cloud-send-knobs',
      userId: () => 'user',
      syncMix: () => false,
      tracks: () => tracksWith(currentSends()),
      localMix: { byTrackId: () => ({}), apply: () => undefined, persist: () => undefined },
      optimisticTrackIds: () => new Set(),
      canWriteTrack: () => true,
      pushHistory: (entry, mergeKey, mergeWindowMs) => {
        history.push(entry)
        manager.push(entry, mergeKey, mergeWindowMs)
      },
      serverTrackState: server,
    })
  })

  await Bun.sleep(0)

  return { controller, manager, history, published, setServer, setSends, close: () => { dispose(); restoreWindow(); publish.mockRestore() } }
}

test('cancelling a track routing write also drops its pending send writes', async () => {
  const world = await open()

  try {
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    world.controller.cancelTrackRoutingWrite(sourceId)
    await Bun.sleep(200)
    expect(world.published).toEqual([])
  } finally {
    world.close()
  }
})

test('a send gesture keeps a pending output change of the same track', async () => {
  const world = await open()

  try {
    world.controller.updateTrackOutputTargetId(sourceId, groupId)
    world.controller.previewTrackSendAmount(sourceId, returnA, 0.5)
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await Bun.sleep(200)
    expect(world.published.map((operation) => operation.kind).sort()).toEqual(['tracks.setRouting', 'tracks.setSendAmount'])
  } finally {
    world.close()
  }
})

test('a collaborator changing another send does not keep this send overlay pending', async () => {
  const world = await open()

  try {
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await Bun.sleep(200)
    expect(world.published).toEqual([{ kind: 'tracks.setSendAmount', payload: { trackId: sourceId, targetId: returnA, amount: 0.5 } }])
    flushChain()
    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([{ targetId: returnA, amount: 0.5 }])

    world.setServer(serverState([{ targetId: returnA, amount: 0.5 }, { targetId: returnB, amount: 0.7 }]))
    flushChain()
    expect(world.controller.pendingSharedTrackRouting().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('separate send gestures in quick succession each make an undo entry', async () => {
  const world = await open()

  try {
    for (const [targetId, amount] of [[returnA, 0.5], [returnB, 0.4], [returnA, 0.8]] as const) {
      world.controller.updateTrackSendAmount(sourceId, targetId, amount)
    }

    expect(world.manager.snapshot().undo).toHaveLength(3)
  } finally {
    world.close()
  }
})

test('cancelling one send write leaves another send write of the track pending', async () => {
  const world = await open()

  try {
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    world.controller.updateTrackSendAmount(sourceId, returnB, 0.4)
    world.controller.cancelTrackRoutingWrite(sourceId, returnB)
    await Bun.sleep(200)
    expect(world.published).toEqual([{ kind: 'tracks.setSendAmount', payload: { trackId: sourceId, targetId: returnA, amount: 0.5 } }])
  } finally {
    world.close()
  }
})

test('applying one send shows it over the current routing and keeps a collaborator send', async () => {
  const world = await open([{ targetId: returnB, amount: 0.7 }])

  try {
    world.controller.applyTrackSend(sourceId, { targetId: returnA, amount: 0.4, tap: 'pre-fx' })
    flushChain()

    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.sends.toSorted((left, right) => left.targetId.localeCompare(right.targetId)))
      .toEqual([{ targetId: returnA, amount: 0.4, tap: 'pre-fx' }, { targetId: returnB, amount: 0.7 }])
  } finally {
    world.close()
  }
})

test('resetting the only send to zero shows it removed while the write is pending', async () => {
  const world = await open([{ targetId: returnA, amount: 0.5 }])

  try {
    world.controller.updateTrackSendAmount(sourceId, returnA, 0)
    flushChain()
    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([])
  } finally {
    world.close()
  }
})

test('a send added by a collaborator during the drag stays out of the gesture undo entry', async () => {
  const world = await open()

  try {
    world.controller.previewTrackSendAmount(sourceId, returnA, 0.5)
    world.setSends([{ targetId: returnB, amount: 0.7 }])
    world.setServer(serverState([{ targetId: returnB, amount: 0.7 }]))
    flushChain()
    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.sends.map((send) => send.targetId).toSorted()).toEqual([returnA, returnB])
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)

    const [entry] = world.history

    if (entry?.type !== 'track-routing') throw new Error('Expected a track-routing entry.')
    expect(entry.data.from.sends.map((send) => send.amount)).toEqual([0.7])
    expect(entry.data.to.sends.map((send) => send.amount).toSorted()).toEqual([0.5, 0.7])
  } finally {
    world.close()
  }
})

test('an amount edit writes no tap, so a collaborator tap change survives', async () => {
  const world = await open([{ targetId: returnA, amount: 0.5, tap: 'pre-fx' }])

  try {
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.8)
    await Bun.sleep(200)
    expect(world.published).toEqual([{ kind: 'tracks.setSendAmount', payload: { trackId: sourceId, targetId: returnA, amount: 0.8 } }])
  } finally {
    world.close()
  }
})
