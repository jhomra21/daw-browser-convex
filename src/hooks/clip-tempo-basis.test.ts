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
  expect(dragPersistence).toContain('basisTempoBpm: input.basisTempoBpm')
  expect(resize).toContain('const basisTempoBpm = options.bpm()')
  expect(clipMutations).toContain('basisTempoBpm: input.basisTempoBpm')
})

// The write and the undo entry for one resize must name the same tempo, even when the project tempo moves while the write is in flight.
test('a resize stamps its history entry with the tempo it wrote at', async () => {
  const resize = await readFile(new URL('./useClipResize.ts', import.meta.url), 'utf8')

  expect(resize).toContain('options.historyPush({ ...buildClipTimingHistoryEntry({ projectId: rid, clip, from, to }), basisTempoBpm })')
  expect(resize).not.toContain('basisTempoBpm: options.bpm()')
})
