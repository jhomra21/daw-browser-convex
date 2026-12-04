import { expect, test } from 'bun:test'
import { CloudMoveRunError, cloudMovePhaseLabel, describeCloudMoveBlocker, formatUploadSize } from './view'

test('blockers are described by track and clip name', () => {
  expect(describeCloudMoveBlocker({ reason: 'vst3', trackId: 't', trackName: 'Lead' })).toContain('Lead')
  expect(describeCloudMoveBlocker({ reason: 'vst3', trackId: 't', trackName: 'Lead' })).toContain('VST3')

  const missing = describeCloudMoveBlocker({ reason: 'missing-audio', clipId: 'c', clipName: 'Take 2', trackId: 't', trackName: 'Vocals' })

  expect(missing).toContain('Take 2')
  expect(missing).toContain('Vocals')
})

test('every phase from 0 to 10 has its own label', () => {
  const labels = Array.from({ length: 11 }, (_, phase) => cloudMovePhaseLabel(phase))

  expect(new Set(labels).size).toBe(11)
  expect(labels[2]).toBe('Uploading audio files')
  expect(labels[10]).toBe('Checking the cloud copy')
})

test('upload size is shown in MB with one decimal, and as under 0.1 MB for tiny projects', () => {
  expect(formatUploadSize(2_500_000)).toBe('2.5 MB')
  expect(formatUploadSize(0)).toBe('0 MB')
  expect(formatUploadSize(1000)).toBe('less than 0.1 MB')
})

test('a run error carries the sections that differ', () => {
  const error = new CloudMoveRunError('The cloud project differs.', ['tracks', 'clips'])

  expect(error.sections).toEqual(['tracks', 'clips'])
  expect(error).toBeInstanceOf(Error)
})
