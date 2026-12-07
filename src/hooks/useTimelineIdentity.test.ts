import { expect, test } from 'bun:test'
import { createStore, reconcile } from 'solid-js'
import { createFlushedRoot as createRoot, flushChain } from '~/test-support/create-flushed-root'
import { useTimelineIdentity } from './useTimelineIdentity'

test('identity remembers tracks added and renamed by an in-place cloud view rewrite', () => {
  const [serverData, setServerData] = createStore({
    tracks: [{ _id: 'track-1', name: 'Original' }],
    clips: [],
  })

  let dispose = () => {}

  const identity = createRoot((cleanup) => {
    dispose = cleanup

    return useTimelineIdentity({
      projectId: () => 'cloud-project',
      serverData: () => serverData,
    })
  })

  try {
    expect(identity.trackNamesByHistoryRef().get('track-1')).toBe('Original')
    setServerData(reconcile({
      tracks: [
        { _id: 'track-1', name: 'Renamed' },
        { _id: 'track-2', name: 'Added' },
      ],
      clips: [],
    }))
    flushChain()
    expect(identity.trackHistoryRefsById().get('track-2')).toBe('track-2')
    expect(identity.trackNamesByHistoryRef().get('track-1')).toBe('Renamed')
  } finally {
    dispose()
  }
})
