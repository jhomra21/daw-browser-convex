import { expect, test } from 'bun:test'
import {
  assetCloudIdMappingRows,
  clipCloudIdMappingRows,
  isCloudIdMappingValue,
  readCloudIdsByLocalId,
  trackCloudIdMappingRows,
} from './local-cloud-id-map'

test('track and clip mapping rows round-trip through the readers', () => {
  const tracks = trackCloudIdMappingRows([{ localId: 'track:1', cloudId: 'ct1' }], 5)
  const clips = clipCloudIdMappingRows([{ localId: 'clip:1', cloudId: 'cc1', historyRef: 'clip:1' }], 5)

  expect(tracks.map((row) => row.key)).toEqual(['cloud-id:track:track:1', 'local-id:track:ct1'])
  expect(clips.map((row) => row.key)).toEqual(['cloud-id:clip:clip:1', 'local-id:clip:cc1'])
  expect(isCloudIdMappingValue(tracks[0]?.value)).toBe(true)
  expect(tracks[1]?.value).toBe('track:1')

  const all = [...tracks, ...clips, ...assetCloudIdMappingRows([{ localId: 'asset:1', cloudId: 'k' }], 5)]

  expect(readCloudIdsByLocalId(all, 'track')).toEqual(new Map([['track:1', 'ct1']]))
  expect(readCloudIdsByLocalId(all, 'clip')).toEqual(new Map([['clip:1', 'cc1']]))
  expect(readCloudIdsByLocalId(all, 'asset')).toEqual(new Map([['asset:1', 'k']]))
})
