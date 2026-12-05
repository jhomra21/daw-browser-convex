import { expect, test } from 'bun:test'
import { liveParameterOfLane, mixerLiveInstanceId } from './live-processor-control'

test('a track pan lane drives the mixer pan of its node', () => {
  expect(liveParameterOfLane({ kind: 'track', trackId: 'track-1' }, 'pan')).toEqual({ instanceId: mixerLiveInstanceId('track-1'), parameterId: 'mixer.pan' })
})

test('the master has no pan lane', () => {
  expect(liveParameterOfLane({ kind: 'master' }, 'pan')).toBeUndefined()
})
