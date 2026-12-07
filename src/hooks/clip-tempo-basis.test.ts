import { expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'

test('cloud clip move and resize persistence include the edit-time project tempo', async () => {
  const [drag, resize, dragPersistence, clipMutations] = await Promise.all([
    readFile(new URL('./useClipDrag.ts', import.meta.url), 'utf8'),
    readFile(new URL('./useClipResize.ts', import.meta.url), 'utf8'),
    readFile(new URL('../lib/clip-drag-persistence.ts', import.meta.url), 'utf8'),
    readFile(new URL('../lib/clip-mutations.ts', import.meta.url), 'utf8'),
  ])

  expect(drag).toContain('const basisTempoBpm = options.bpm()')
  expect(dragPersistence).toContain('moveCloudClip = async (move: ClipMove, basisTempoBpm: number)')
  expect(resize).toContain('const basisTempoBpm = options.bpm()')
  expect(clipMutations).toContain('basisTempoBpm: input.basisTempoBpm')
})

// An envelope read after the clips were created is at the tempo of that moment; the pasted points are converted to it, and the
// write and its undo entry name it, so a tempo change in flight does not move the points the paste left alone.
test('a paste writes and stamps its automation at the tempo the envelope was read at', async () => {
  const actions = await readFile(new URL('./useTimelineClipActions.ts', import.meta.url), 'utf8')

  expect(actions).toContain('const automationBasisTempoBpm = bpm()')
  expect(actions).toContain('createTimelineAutomationWriteAdapter({ projectId: rid, userId: uid, basisTempoBpm: automationBasisTempoBpm })')
  expect(actions).toContain('retempo: { fromBpm: basisTempoBpm, toBpm: automationBasisTempoBpm }')
  expect(actions).toContain('before: existing ?? null, after: next, basisTempoBpm: automationBasisTempoBpm')
})

// The write and the undo entry for one resize must name the same tempo, even when the project tempo moves while the write is in flight.
test('a resize stamps its history entry with the tempo it wrote at', async () => {
  const resize = await readFile(new URL('./useClipResize.ts', import.meta.url), 'utf8')

  expect(resize).toContain('buildClipTimingHistoryEntry({ projectId: rid, clip, from, to, basisTempoBpm })')
  expect(resize).not.toContain('basisTempoBpm: options.bpm()')
})
