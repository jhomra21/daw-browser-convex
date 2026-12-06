import { expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'

test('cloud clip move and resize persistence include the edit-time project tempo', async () => {
  const [drag, resize, dragPersistence, clipMutations] = await Promise.all([
    readFile(new URL('./useClipDrag.ts', import.meta.url), 'utf8'),
    readFile(new URL('./useClipResize.ts', import.meta.url), 'utf8'),
    readFile(new URL('../lib/clip-drag-persistence.ts', import.meta.url), 'utf8'),
    readFile(new URL('../lib/clip-mutations.ts', import.meta.url), 'utf8'),
  ])

  expect(drag).toContain('bpm: options.bpm')
  expect(dragPersistence).toContain('basisTempoBpm: input.bpm()')
  expect(resize).toContain('basisTempoBpm: options.bpm()')
  expect(clipMutations).toContain('basisTempoBpm: input.basisTempoBpm')
})
