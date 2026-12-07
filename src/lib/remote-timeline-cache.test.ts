import { expect, test } from 'bun:test'
import { createStore, reconcile } from 'solid-js'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'
import { createRemoteTimelineCacheEffect } from './remote-timeline-cache'

test('remote timeline cache follows in-place server row rewrites', () => {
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
    expect(writes).toEqual(['Original', 'Moved by collaborator'])
  } finally {
    dispose()
  }
})
