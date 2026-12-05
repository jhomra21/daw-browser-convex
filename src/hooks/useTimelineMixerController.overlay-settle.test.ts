import { expect, spyOn, test } from 'bun:test'
import 'fake-indexeddb/auto'
import { createSignal } from 'solid-js'
import { z } from 'zod'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'

import { enqueueSharedOutboxOperation, SharedOutboxQueuedError } from '~/lib/shared-outbox'
import { SharedTimelineOperationRejectedError } from '~/lib/shared-timeline-operations-api'
import * as publishers from '~/lib/shared-outbox-publishers'
import { installHermeticWindow } from '~/lib/test/hermetic-browser-environment'
import type { Track } from '@daw-browser/timeline-core/types'
import type { ServerTrackState } from './timeline-mixer-controller-types'
import { useTimelineMixerController } from './useTimelineMixerController'

// How a pending overlay could outlive its write
// - a collaborator's value arrives after our write was accepted                 -> accepted-then-overwritten
// - a snapshot that predates our accepted write drops the overlay early         -> waits-for-next-snapshot
// - a refused write leaves its overlay over the real server value               -> refused-restores-server
// - a refused send write drops another send's overlay, or none at all           -> refused-only-that-send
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

type Outcome = 'accept' | 'refuse' | 'hold' | 'queue' | 'queue-then-dead-letter'

const open = async (outcome: (kind: string, payload: string) => Outcome = () => 'accept') => {
  const held: Array<() => void> = []

  const publish = spyOn(publishers, 'publishDurableSharedTimelineOperation').mockImplementation(async (input) => {
    const decided = outcome(input.operation.kind, JSON.stringify(input.operation.payload))

    if (decided === 'refuse') throw new Error('Permanent failure: refused')

    if (decided === 'queue' || decided === 'queue-then-dead-letter') {
      const entry = await enqueueSharedOutboxOperation({
        projectId: input.projectId,
        userId: input.userId,
        kind: input.operation.kind,
        payload: z.json().parse(input.operation.payload),
        error: decided === 'queue' ? undefined : new SharedTimelineOperationRejectedError('refused'),
      })

      throw new SharedOutboxQueuedError(input.operation.kind, entry.id)
    }

    if (decided === 'hold') await new Promise<void>((resolve) => held.push(resolve))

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

test('a volume overlay settles when a collaborator overwrites it after our write was accepted', async () => {
  const world = await open()

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    expect(world.controller.pendingSharedTrackVolumes().get(sourceId)).toBe(0.5)
    world.snapshot({ volume: 0.3 })
    expect(world.controller.pendingSharedTrackVolumes().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('a volume overlay waits for a snapshot that arrives after the write was accepted', async () => {
  const world = await open(() => 'hold')

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    world.snapshot({ volume: 0.3 })
    expect(world.controller.pendingSharedTrackVolumes().get(sourceId)).toBe(0.5)
    world.release()
    await Bun.sleep(0)
    expect(world.controller.pendingSharedTrackVolumes().get(sourceId)).toBe(0.5)
    world.snapshot({ volume: 0.5 })
    expect(world.controller.pendingSharedTrackVolumes().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('a newer volume write is not settled by an older write being accepted', async () => {
  const world = await open((_kind, payload) => (payload.includes('0.5') ? 'hold' : 'accept'))

  try {
    world.controller.setTrackVolume(sourceId, 0.5)
    await world.written()
    world.controller.setTrackVolume(sourceId, 0.6)
    world.release()
    await Bun.sleep(0)
    world.snapshot({ volume: 0.3 })
    expect(world.controller.pendingSharedTrackVolumes().get(sourceId)).toBe(0.6)
    await world.written()
    world.snapshot({ volume: 0.3 })
    expect(world.controller.pendingSharedTrackVolumes().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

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

test('a pan overlay settles when a collaborator overwrites it after our write was accepted', async () => {
  const world = await open()

  try {
    world.controller.setTrackPan(sourceId, 0.5)
    await world.written()
    expect(world.controller.pendingSharedTrackPans().get(sourceId)).toBe(0.5)
    world.snapshot({ pan: -0.4 })
    expect(world.controller.pendingSharedTrackPans().has(sourceId)).toBe(false)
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

test('a mute overlay settles when a collaborator overwrites it after our write was accepted', async () => {
  const world = await open()

  try {
    world.controller.handleToggleTrackMute(sourceId)
    await world.written()
    expect(world.controller.pendingSharedTrackMix().get(sourceId)?.muted).toBe(true)
    world.snapshot({ muted: false })
    expect(world.controller.pendingSharedTrackMix().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('a send overlay settles when a collaborator overwrites it after our write was accepted', async () => {
  const world = await open()

  try {
    world.controller.updateTrackSendAmount(sourceId, returnA, 0.5)
    await world.written()
    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.sends).toEqual([{ targetId: returnA, amount: 0.5 }])
    world.snapshot({ sends: [{ targetId: returnA, amount: 0.8 }] })
    expect(world.controller.pendingSharedTrackRouting().has(sourceId)).toBe(false)
  } finally {
    world.close()
  }
})

test('an output overlay settles when a collaborator overwrites it after our write was accepted', async () => {
  const world = await open()

  try {
    world.controller.updateTrackOutputTargetId(sourceId, groupId)
    await world.written()
    expect(world.controller.pendingSharedTrackRouting().get(sourceId)?.outputTargetId).toBe(groupId)
    world.snapshot({})
    expect(world.controller.pendingSharedTrackRouting().has(sourceId)).toBe(false)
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
