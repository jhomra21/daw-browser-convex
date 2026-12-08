import { expect, test } from 'bun:test'

import { emptyDevicesMessage } from './empty-devices-message'

test('the Master track points at Effects', () => {
  expect(emptyDevicesMessage('master')).toBe('No devices on the Master track. Drag an effect here from Effects.')
})

test('a track points at the left panel', () => {
  expect(emptyDevicesMessage('track-1')).toBe('No devices on this track. Drag an instrument or effect here from the left panel.')
})

test('no wording names the Browser or the master bus', () => {
  expect(`${emptyDevicesMessage('master')} ${emptyDevicesMessage('track-1')}`).not.toMatch(/Browser|master bus/)
})
