import { expect, test } from 'bun:test'
import { convexTest } from 'convex-test'
import { createStore } from 'solid-js'
import schema from '../../../convex/schema'
import { convexTrackFreezes } from './convex-track-freezes'
import { modules } from './freeze-cloud-test-support'

const storedFreezeRows = async () => {
  const t = convexTest(schema, modules)

  return t.run(async (ctx) => {
    const trackId = await ctx.db.insert('tracks', { projectId: 'project', name: 'Keys', index: 0, kind: 'instrument' })

    await ctx.db.insert('trackFreezes', {
      projectId: 'project', trackId, freezeId: 'freeze-1', state: 'frozen', startedBy: 'owner', createdAt: 1, renderedBpm: 120,
      renderedWith: { runtime: 'browser', timeSignature: { numerator: 4, denominator: 4 }, sampleRate: 48000, tail: { thresholdDbfs: -60, holdSec: 0.5, maximumSec: 8 } },
      segments: [{ id: 'segment-1', assetKey: 'asset-1', startSec: 0, durationSec: 4, sampleRate: 48000, channelCount: 2 }],
      windows: [{ id: 'window-1', segmentId: 'segment-1', contentOriginFileSec: 0, bodyEndFileSec: 2, tailEndFileSec: 3 }],
      clipWindows: [{ clipKey: 'clip-1', windowId: 'window-1' }],
      lockedInputsFingerprint: 'locked', clipsFingerprintAtFreeze: 'clips',
    })

    return ctx.db.query('trackFreezes').collect()
  })
}

// The query layer hands the client its rows as Solid store proxies, which the playback snapshot cannot structured-clone.
test('a freeze read from store-backed Convex rows is plain data that structuredClone accepts', async () => {
  const [rows] = createStore(await storedFreezeRows())
  const [freeze] = convexTrackFreezes(rows)

  expect(freeze).toBeDefined()
  expect(structuredClone(freeze)).toEqual(freeze)
})
