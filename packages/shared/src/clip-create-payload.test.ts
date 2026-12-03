import { expect, test } from 'bun:test'
import { buildClipCreatePayload } from './clip-create-payload'
import { readSharedTimelineClipCreatePayload } from './shared-timeline-operations'
import { parseJsonValue } from './json-value'

const midiClip = { startSec: 1, duration: 2, midi: { wave: 'sine' as const, notes: [] } }

// The key names the clip a split, duplicate or paste copies. It rides the create payload to the server and is never stored on a clip.
test('a create payload carries the clip a copy was made from, through the shared operation reader', () => {
  const payload = buildClipCreatePayload({ projectId: 'p', trackId: 't', clip: midiClip, freezeSourceClipKey: 'history-a' })

  expect(payload.freezeSourceClipKey).toBe('history-a')
  expect(readSharedTimelineClipCreatePayload(parseJsonValue(payload))?.freezeSourceClipKey).toBe('history-a')
})

test('a create payload without a source clip has no key', () => {
  const payload = buildClipCreatePayload({ projectId: 'p', trackId: 't', clip: midiClip })

  expect('freezeSourceClipKey' in payload).toBe(false)
  expect(readSharedTimelineClipCreatePayload(parseJsonValue(payload))?.freezeSourceClipKey).toBeUndefined()
})
