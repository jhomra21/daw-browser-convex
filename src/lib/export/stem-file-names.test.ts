import { expect, test } from 'bun:test'

import { createUniqueStemFileName, sanitizeStemFileName } from './stem-file-names'

test('sanitizes stem names and adds suffixes without collisions', () => {
  const usedNames = new Set<string>()

  expect(sanitizeStemFileName(`  Drums / Kick: "Close"  `)).toBe('Drums - Kick- -Close-')
  expect(createUniqueStemFileName('Drums / Kick', '.wav', usedNames)).toBe('Drums - Kick.wav')
  expect(createUniqueStemFileName('Drums / Kick', '.wav', usedNames)).toBe('Drums - Kick 2.wav')
  expect(createUniqueStemFileName('   ', '.wav', usedNames)).toBe('stem.wav')
})

test('a stem is named after the project and its track', () => {
  const usedNames = new Set<string>()

  expect(createUniqueStemFileName('Kick', '.wav', usedNames, 'My Song')).toBe('My Song - Kick.wav')
  expect(createUniqueStemFileName('Kick', '.wav', usedNames, 'My Song')).toBe('My Song - Kick 2.wav')
  expect(createUniqueStemFileName('Kick/Snare', '.flac', usedNames, 'A:B')).toBe('A-B - Kick-Snare.flac')
  expect(createUniqueStemFileName('Kick', '.wav', usedNames, '  ')).toBe('Kick.wav')
})
