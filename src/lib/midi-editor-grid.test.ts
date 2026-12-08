import { expect, test } from 'bun:test'

import { createMidiEditorGrid } from './midi-editor-grid'

const grid = createMidiEditorGrid(120, 4, 4)
const first = grid.noteFromCell({ col: 0, row: 48 }, 'first', 2)
const second = grid.noteFromCell({ col: 0, row: 48 }, 'second', 3)

test('MIDI grid preserves IDs and channels while moving and resizing notes', () => {
  const moved = grid.noteFromDrag(
    grid.createNoteDrag({ note: first, mode: 'move', cell: { col: 0, row: 48 }, pointerStep: 0 }),
    { col: 2, row: 46 },
    2,
  )

  const resized = grid.noteFromDrag(
    grid.createNoteDrag({ note: first, mode: 'resize', cell: { col: 0, row: 48 }, pointerStep: 0 }),
    { col: 3, row: 48 },
    3,
  )

  expect(moved).toMatchObject({ id: 'first', channel: 2, beat: 2 })
  expect(resized).toMatchObject({ id: 'first', channel: 2, length: 4 })
})

test('MIDI grid targets duplicate cells by durable ID', () => {
  const reordered = [second, first]
  expect(grid.findNoteAtCell(reordered, { col: 0, row: 48 })?.id).toBe('second')
  expect(grid.removeNoteById(reordered, 'first')).toEqual([second])
  expect(grid.replaceNoteById(reordered, 'first', { ...first, pitch: 61 })).toEqual([
    second,
    { ...first, pitch: 61 },
  ])
  expect(grid.removeNoteById(reordered, 'missing')).toEqual(reordered)
})

test("MIDI editor opens scrolled so the clip's notes are centred, or middle C when it has none", () => {
  const viewportHeight = 400
  const rowCentre = (pitch: number) => (108 - pitch) * 20 + 10
  expect(grid.initialScrollTop([], viewportHeight)).toBe(rowCentre(60) - viewportHeight / 2)
  const notes = [72, 76].map((pitch, index) => grid.noteFromCell({ col: index, row: 108 - pitch }, String(index), 1))
  expect(grid.initialScrollTop(notes, viewportHeight)).toBe(rowCentre(74) - viewportHeight / 2)
  const top = [grid.noteFromCell({ col: 0, row: 0 }, 'top', 1)]
  expect(grid.initialScrollTop(top, viewportHeight)).toBe(0)
  const bottom = [grid.noteFromCell({ col: 0, row: 96 }, 'bottom', 1)]
  expect(grid.initialScrollTop(bottom, viewportHeight)).toBe(grid.contentHeight - viewportHeight)
})
