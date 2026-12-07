import { expect, test } from 'bun:test'
import { createSignal, createStore, reconcile } from 'solid-js'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'
import { withLocalProjectAssetLock } from './local-project-asset-lock'
import { createRemoteTimelineCacheEffect } from './remote-timeline-cache'

test('remote timeline cache follows in-place server row rewrites', async () => {
  const [data, setData] = createStore({
    tracks: [{ id: 'track-1', name: 'Original' }],
    clips: [],
    sidechainRoutes: [],
    mixerSettings: { masterVolume: 1 },
  })

  const writes: string[] = []
  let dispose = () => {}

  createRoot((cleanup) => {
    dispose = cleanup

    createRemoteTimelineCacheEffect({
      projectId: () => 'cloud-project',
      data: () => data,
      cache: (_projectId, snapshot) => {
        writes.push(snapshot.tracks[0]?.name ?? '')
      },
    })
  })

  try {
    expect(writes).toEqual(['Original'])
    setData(reconcile({
      tracks: [{ id: 'track-1', name: 'Moved by collaborator' }],
      clips: [],
      sidechainRoutes: [],
      mixerSettings: { masterVolume: 1 },
    }))
    flushChain()
    await Promise.resolve()
    expect(writes).toEqual(['Original', 'Moved by collaborator'])
  } finally {
    dispose()
  }
})

test('remote timeline cache snapshots its input before an async write and project switch', async () => {
  const [data, setData] = createStore({
    tracks: [{ id: 'track-1', name: 'Project A' }],
    clips: [],
    sidechainRoutes: [],
    mixerSettings: { masterVolume: 1 },
  })

  const [projectId, setProjectId] = createSignal('cloud-project')
  let releaseWrite = () => {}
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
  let persisted: { projectId: string; name: string; masterVolume: number } | undefined
  let writeStarted = false
  let dispose = () => {}

  createRoot((cleanup) => {
    dispose = cleanup
    createRemoteTimelineCacheEffect({
      projectId,
      data: () => data,
      cache: async (targetProjectId, snapshot) => {
        writeStarted = true
        await writeGate
        persisted = {
          projectId: targetProjectId,
          name: snapshot.tracks[0]?.name ?? '',
          masterVolume: snapshot.mixerSettings.masterVolume,
        }
      },
    })
  })

  try {
    expect(writeStarted).toBe(true)
    setData(reconcile({
      tracks: [{ id: 'track-1', name: 'Project B' }],
      clips: [],
      sidechainRoutes: [],
      mixerSettings: { masterVolume: 0.25 },
    }))
    setProjectId('cloud-project-b')
    flushChain()
    releaseWrite()
    await Promise.resolve()
    expect(persisted).toEqual({ projectId: 'cloud-project', name: 'Project A', masterVolume: 1 })
  } finally {
    releaseWrite()
    dispose()
  }
})

test('remote timeline cache coalesces writes to the latest pending snapshot', async () => {
  const [data, setData] = createStore({
    tracks: [{ id: 'track-1', name: '0' }],
    clips: [],
    sidechainRoutes: [],
    mixerSettings: { masterVolume: 1 },
  })

  let releaseLock = () => {}
  let beginLock = () => {}
  const lockStarted = new Promise<void>((resolve) => { beginLock = resolve })
  const lockGate = new Promise<void>((resolve) => { releaseLock = resolve })

  const lock = withLocalProjectAssetLock('cloud-project', async () => {
    beginLock()
    await lockGate
  })

  const writes: string[] = []
  let finishWrites = () => {}
  const twoWritesFinished = new Promise<void>((resolve) => { finishWrites = resolve })
  let dispose = () => {}

  await lockStarted
  createRoot((cleanup) => {
    dispose = cleanup
    createRemoteTimelineCacheEffect({
      projectId: () => 'cloud-project',
      data: () => data,
      cache: (projectId, snapshot) => withLocalProjectAssetLock(projectId, async () => {
        writes.push(snapshot.tracks[0]?.name ?? '')

        if (writes.length === 2) finishWrites()
      }),
    })
  })

  try {
    for (let index = 1; index <= 20; index++) {
      setData(reconcile({
        tracks: [{ id: 'track-1', name: String(index) }],
        clips: [],
        sidechainRoutes: [],
        mixerSettings: { masterVolume: 1 },
      }))
      flushChain()
    }

    expect(writes).toEqual([])
    releaseLock()
    await lock
    await twoWritesFinished
    expect(writes).toHaveLength(2)
    expect(writes).toEqual(['0', '20'])
  } finally {
    releaseLock()
    dispose()
  }
})

test('remote timeline cache keeps pending snapshots for each project', async () => {
  const [projectId, setProjectId] = createSignal('project-a')

  const [data, setData] = createStore({
    tracks: [{ id: 'track-1', name: 'Original A' }],
    clips: [],
    sidechainRoutes: [],
    mixerSettings: { masterVolume: 1 },
  })

  let releaseWrite = () => {}
  const writeGate = new Promise<void>((resolve) => { releaseWrite = resolve })
  const writes: Array<{ projectId: string; name: string }> = []
  let dispose = () => {}

  createRoot((cleanup) => {
    dispose = cleanup
    createRemoteTimelineCacheEffect({
      projectId,
      data: () => data,
      cache: async (targetProjectId, snapshot) => {
        if (writes.length === 0) await writeGate
        writes.push({ projectId: targetProjectId, name: snapshot.tracks[0]?.name ?? '' })
      },
    })
  })

  try {
    setData(reconcile({
      tracks: [{ id: 'track-1', name: 'Renamed A' }],
      clips: [],
      sidechainRoutes: [],
      mixerSettings: { masterVolume: 1 },
    }))
    flushChain()
    setProjectId('project-b')
    setData(reconcile({
      tracks: [{ id: 'track-2', name: 'Track B' }],
      clips: [],
      sidechainRoutes: [],
      mixerSettings: { masterVolume: 1 },
    }))
    flushChain()

    releaseWrite()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()

    expect(writes).toEqual([
      { projectId: 'project-a', name: 'Original A' },
      { projectId: 'project-a', name: 'Renamed A' },
      { projectId: 'project-b', name: 'Track B' },
    ])
  } finally {
    releaseWrite()
    dispose()
  }
})
