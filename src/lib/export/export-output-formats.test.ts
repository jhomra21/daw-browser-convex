import { expect, test } from 'bun:test'

import { createMixdownFileName } from './export-output-formats'

test('a mixdown is named after the project with the format extension', () => {
  expect(createMixdownFileName('My Song', 'wav')).toBe('My Song.wav')
  expect(createMixdownFileName('My Song', 'ogg-opus')).toBe('My Song.ogg')
})

test('a project name is made safe for file systems but keeps apostrophes', () => {
  expect(createMixdownFileName(`  Dave's Mix: v2/final  `, 'flac')).toBe(`Dave's Mix- v2-final.flac`)
})

test('an export without a project name falls back to Untitled', () => {
  expect(createMixdownFileName(undefined, 'mp3')).toBe('Untitled.mp3')
  expect(createMixdownFileName('   ', 'mp3')).toBe('Untitled.mp3')
})
