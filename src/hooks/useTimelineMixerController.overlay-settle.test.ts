import { expect, spyOn, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { createSignal } from 'solid-js'
import { z } from 'zod'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'

import { enqueueSharedOutboxOperation, SharedOutboxQueuedError } from '~/lib/shared-outbox'
import { SharedTimelineOperationRejectedError } from '~/lib/shared-timeline-operations-api'
import * as publishers from '~/lib/shared-outbox-publishers'
import * as outbox from '~/lib/shared-outbox'
import * as settlements from '~/lib/shared-outbox-settlement'
import { installHermeticWindow } from '~/lib/test/hermetic-browser-environment'
import type { Track } from '@daw-browser/timeline-core/types'
import type { ServerTrackState } from './timeline-mixer-controller-types'
import { useTimelineMixerController } from './useTimelineMixerController'

// How a pending overlay could outlive, or wrongly drop, its write
// - a refused write leaves its overlay over the real server value               -> refused-restores-server
// - a refused send write drops another send's overlay, or none at all           -> refused-only-that-send
// - an old refusal erases a newer edit that has the same value                  -> refusal-by-version
// - a queued mute whose recorded result is access-denied counts as applied      -> queued-access-denied
// - a queued write's outbox listener outlives the controller or a read error    -> listener-released
// - a snapshot holding the previewed amount drops a send mid-gesture            -> gesture-holds-overlay
// - an old refusal clears a field a newer mute/solo write re-asserted            -> refusal-by-version
// - a write's late queued result follows the outbox after the controller went    -> listener-released
// - a snapshot that matched during the drag leaves the overlay after the commit  -> gesture-settles-on-commit
const sourceId = 'source'
const returnA = 'return-a'
const returnB = 'return-b'
const groupId = 'group'

const tracks: Track[] = [
  { id: sourceId, name: 'Source', volume: 0.8, clips: [], channelRole: 'track' },
  { id: returnA, name: 'A', volume: 0.8, clips: [], channelRole: 'return' },
  { id: returnB, name: 'B', volume: 0.8, clips: [], channelRole: 'return' },
  { id: groupId, name: 'Group', volume: 0.8, clips: [], channelRole: 'group' },
]

type Server = { volume?: number; pan?: number; muted?: boolean; sends?: Array<{ targetId: string; amount: number }> }

const serverState = ({ volume = 0.8, pan = 0, muted = false, sends = [] }: Server = {}): ServerTrackState => ({
  serverVolumes: new Map([[sourceId, volume]]),
  serverPans: new Map([[sourceId, pan]]),
  serverMuted: new Map([[sourceId, muted]]),
  serverSoloed: new Map([[sourceId, false]]),
  serverRouting: new Map([[sourceId, { sends, outputTargetId: undefined }]]),
})

type Outcome = 'accept' | 'refuse' | 'refuse-held' | 'hold' | 'hold-then-queue' | 'queue' | 'queue-then-dead-letter'

const open = async (outcome: (kind: string, payload: string) => Outcome = () => 'accept') => {
  const held: Array<() => void> = []

  const publish = spyOn(publishers, 'publishDurableSharedTimelineOperation').mockImplementation(async (input) => {
    const decided = outcome(input.operation.kind, JSON.stringify(input.operation.payload))

    if (decided === 'refuse') throw new Error('Permanent failure: refused')

    if (decided === 'hold-then-queue') await new Promise<void>((resolve) => held.push(resolve))

    if (decided === 'queue' || decided === 'queue-then-dead-letter' || decided === 'hold-then-queue') {
      const entry = await enqueueSharedOutboxOperation({
        projectId: input.projectId,
        userId: input.userId,
        kind: input.operation.kind,
        payload: z.json().parse(JSON.parse(JSON.stringify(input.operation.payload))),
        error: decided === 'queue' ? undefined : new SharedTimelineOperationRejectedError('refused'),
      })

      throw new SharedOutboxQueuedError(input.operation.kind, entry.id)
    }

    if (decided === 'hold' || decided === 'refuse-held') await new Promise<void>((resolve) => held.push(resolve))

    if (decided === 'refuse-held') throw new Error('Permanent failure: refused')

    return { status: 'applied' }
  })

  const restoreWindow = installHermeticWindow({ clearTimeout, setTimeout })
  const [server, setServer] = createSignal<ServerTrackState | null>(serverState())
  let dispose: () => void = () => undefined

  const controller = createRoot((cleanup) => {
    dispose = cleanup

    return useTimelineMixerController({
      projectId: () => 'cloud-overlay-settle',
      userId: () => 'user',
      syncMix: () => false,
      tracks: () => tracks,
      localMix: { byTrackId: () => ({}), apply: () => undefined, persist: () => undefined },
      optimisticTrackIds: () => new Set(),
      canWriteTrack: () => true,
      pushHistory: () => undefined,
      serverTrackState: server,
    })
  })

  await Bun.sleep(0)

  const snapshot = (next: Server) => {
    setServer(serverState(next))
    flushChain()
  }

  const written = async () => {
    await Bun.sleep(200)
    flushChain()
  }

  return { controller, snapshot, written, release: () => { for (const resolve of held.splice(0)) resolve() }, close: () => { dispose(); restoreWindow(); publish.mockRestore() } }
}

test('a volume overlay whose write the outbox only admitted stays over a collaborator value until it is applied', async () => {
  const world = await open(() => 'queue')

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    world.snapshot({ volume: 0.3 })
    expect(world.controller.pendingSharedTrackVolumes().get(sourceId)).toBe(0.5)
  } finally {
    world.close()
  }
})

test('an admitted volume write that is later dead-lettered restores the server value', async () => {
  const world = await open(() => 'queue-then-dead-letter')

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    await Bun.sleep(20)
    expect(world.controller.pendingSharedTrackVolumes().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('a refused volume write restores the server value at once', async () => {
  const world = await open(() => 'refuse')

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    expect(world.controller.pendingSharedTrackVolumes().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('a refused pan write restores the server value at once', async () => {
  const world = await open(() => 'refuse')

  try {
    world.controller.setTrackPan(sourceId, 0.5)
    await world.written()
    expect(world.controller.pendingSharedTrackPans().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('a refused send write drops only that send overlay and keeps the other one pending', async () => {
  const world = await open((_kind, payload) => (payload.includes(returnA) ? 'refuse' : 'hold'))

  try {
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    world.controller.updateTrackSendAmount(sourceId, returnB, 0.4)
    await world.written()
    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([{ targetId: returnB, amount: 0.4 }])
  } finally {
    world.release()
    world.close()
  }
})

test('a refused whole-routing write restores the server routing', async () => {
  const world = await open(() => 'refuse')

  try {
    world.controller.updateTrackOutputTargetId(sourceId, groupId)
    await world.written()
    expect(world.controller.pendingSharedTrackRouting().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('an old refused volume write does not erase a newer edit with the same value', async () => {
  let calls = 0
  const world = await open(() => (++calls === 1 ? 'refuse-held' : calls === 2 ? 'accept' : 'hold'))

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    world.controller.setTrackVolume(sourceId, 0.6)
    await world.written()
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    world.release()
    await Bun.sleep(20)
    expect(world.controller.pendingSharedTrackVolumes().get(sourceId)).toBe(0.5)
  } finally {
    world.release()
    world.close()
  }
})

test('an old refused pan write does not erase a newer edit with the same value', async () => {
  let calls = 0
  const world = await open(() => (++calls === 1 ? 'refuse-held' : calls === 2 ? 'accept' : 'hold'))

  try {
    world.controller.setTrackPan(sourceId, 0.5)
    await world.written()
    world.controller.setTrackPan(sourceId, 0.6)
    await world.written()
    world.controller.setTrackPan(sourceId, 0.5)
    await world.written()
    world.release()
    await Bun.sleep(20)
    expect(world.controller.pendingSharedTrackPans().get(sourceId)).toBe(0.5)
  } finally {
    world.release()
    world.close()
  }
})

test('an old refused send write does not erase a newer edit with the same amount', async () => {
  let calls = 0
  const world = await open(() => (++calls === 1 ? 'refuse-held' : calls === 2 ? 'accept' : 'hold'))

  try {
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await world.written()
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.6)
    await world.written()
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await world.written()
    world.release()
    await Bun.sleep(20)
    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([{ targetId: returnA, amount: 0.5 }])
  } finally {
    world.release()
    world.close()
  }
})

test('a queued mute whose recorded result is access-denied is refused', async () => {
  const read = spyOn(outbox, 'readSharedOutboxOperation').mockResolvedValue({ status: 'applied', result: { status: 'access-denied' }, completionOwner: 'background' })
  const world = await open(() => 'queue')

  try {
    world.controller.handleToggleTrackMute(sourceId)
    await world.written()
    expect(world.controller.pendingSharedTrackMix().has(sourceId)).toBe(false)
  } finally {
    world.close()
    read.mockRestore()
  }
})

test('queued-write listeners are released when the controller is disposed', async () => {
  const unsubscribed: string[] = []
  const subscribed = spyOn(settlements, 'subscribeToSharedOutboxSettlements').mockImplementation(() => () => { unsubscribed.push('x') })
  const world = await open(() => 'queue')

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    expect(subscribed.mock.calls.length).toBe(1)
    expect(unsubscribed).toEqual([])
    world.close()
    expect(unsubscribed).toEqual(['x'])
  } finally {
    world.close()
    subscribed.mockRestore()
  }
})

test('a queued-write listener is released when reading the outbox fails', async () => {
  const unsubscribed: string[] = []
  const subscribed = spyOn(settlements, 'subscribeToSharedOutboxSettlements').mockImplementation(() => () => { unsubscribed.push('x') })
  const read = spyOn(outbox, 'readSharedOutboxOperation').mockRejectedValue(new Error('IndexedDB closed'))
  const world = await open(() => 'queue')

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    expect(unsubscribed).toEqual(['x'])
  } finally {
    world.close()
    read.mockRestore()
    subscribed.mockRestore()
  }
})

test('a send previewed mid-gesture stays over a snapshot that holds its amount, and settles after the commit', async () => {
  const world = await open()

  try {
    world.controller.previewTrackSendAmount(sourceId, returnA, 0.5)
    world.snapshot({ sends: [{ targetId: returnA, amount: 0.5 }] })
    world.snapshot({ sends: [{ targetId: returnA, amount: 0.3 }] })
    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([{ targetId: returnA, amount: 0.5 }])
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await world.written()
    world.snapshot({ sends: [{ targetId: returnA, amount: 0.5 }] })
    expect(world.controller.pendingSharedTrackRouting().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('an old refused mute write does not clear the mute a newer solo write carries again', async () => {
  let calls = 0
  const world = await open(() => (++calls === 1 ? 'refuse-held' : 'accept'))

  try {
    world.controller.handleToggleTrackMute(sourceId)
    await world.written()
    world.controller.handleToggleTrackSolo(sourceId)
    await world.written()
    world.release()
    await Bun.sleep(20)
    expect(world.controller.pendingSharedTrackMix().get(sourceId)).toEqual({ muted: true, soloed: true })
  } finally {
    world.release()
    world.close()
  }
})

test('a write result that is queued after the controller is disposed is not followed', async () => {
  const subscribed = spyOn(settlements, 'subscribeToSharedOutboxSettlements').mockImplementation(() => () => undefined)
  const world = await open(() => 'hold-then-queue')

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    world.close()
    world.release()
    await Bun.sleep(50)
    expect(subscribed.mock.calls.length).toBe(0)
  } finally {
    world.close()
    subscribed.mockRestore()
  }
})

test('a send whose amount a snapshot held during the drag settles at the commit, so a later collaborator value shows', async () => {
  const world = await open()

  try {
    world.controller.previewTrackSendAmount(sourceId, returnA, 0.5)
    world.snapshot({ sends: [{ targetId: returnA, amount: 0.5 }] })
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await world.written()
    world.snapshot({ sends: [{ targetId: returnA, amount: 0.3 }] })
    expect(world.controller.pendingSharedTrackRouting().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})
