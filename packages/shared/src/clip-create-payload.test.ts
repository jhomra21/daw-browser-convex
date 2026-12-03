import { expect, test } from 'bun:test'
import { buildClipCreatePayload } from './clip-create-payload'
import { readSharedTimelineClipCreatePayload } from './shared-timeline-operations'
import { parseJsonValue } from './json-value'

const audioClip = {
  startSec: 1,
  duration: 2,
  name: 'Take',
  sampleUrl: '/api/samples/p/asset-1',
  sourceAssetKey: 'asset-1',
  sourceKind: 'upload' as const,
  source: { durationSec: 2, sampleRate: 48_000, channelCount: 2 },
}

const wire = (payload: ReturnType<typeof buildClipCreatePayload>) => {
  const value = parseJsonValue(JSON.parse(JSON.stringify(payload)))

  if (value === undefined) throw new Error('The payload is not JSON')

  return value
}

// The key names the clip a split, duplicate or paste copies. It rides the create payload to the server and is never stored on a clip.
test('a create payload carries the clip a copy was made from, through the shared operation reader', () => {
  const payload = buildClipCreatePayload({ projectId: 'p', trackId: 't', clip: audioClip, freezeSourceClipKey: 'history-a' })

  expect(payload.freezeSourceClipKey).toBe('history-a')
  expect(readSharedTimelineClipCreatePayload(wire(payload))?.freezeSourceClipKey).toBe('history-a')
})

test('a create payload without a source clip has no key', () => {
  const payload = buildClipCreatePayload({ projectId: 'p', trackId: 't', clip: audioClip })

  expect('freezeSourceClipKey' in payload).toBe(false)
  expect(readSharedTimelineClipCreatePayload(wire(payload))?.freezeSourceClipKey).toBeUndefined()
})
