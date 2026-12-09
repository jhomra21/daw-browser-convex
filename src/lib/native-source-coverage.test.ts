import { expect, test } from 'bun:test'
import { audioCoreResamplerMarginFrames } from '@daw-browser/audio-core-contract'
import { nativeMappedSourceCoverage } from './native-source-coverage'

test('hydrates the interpolation neighbors and the kernel margin, clamped to the asset', () => {
  expect(nativeMappedSourceCoverage(1.25, 2, 5)).toEqual({
    startFrame: 0,
    frameCount: 5,
  })
  expect(nativeMappedSourceCoverage(4.25, 1, 5)).toEqual({
    startFrame: 0,
    frameCount: 5,
  })
})

test('reaches the kernel margin before and after a source inside a long asset', () => {
  const margin = audioCoreResamplerMarginFrames

  expect(nativeMappedSourceCoverage(1000.25, 10, 5000)).toEqual({
    startFrame: 1000 - margin,
    frameCount: margin + 11 + margin,
  })
})

test('keeps zero-length coverage at the source edge', () => {
  expect(nativeMappedSourceCoverage(5, 0, 5)).toEqual({
    startFrame: 5,
    frameCount: 0,
  })
  expect(nativeMappedSourceCoverage(6, 0, 5)).toBeUndefined()
})
