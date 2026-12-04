import { expect, test } from 'bun:test'
import {
  assetCloudIdMappingRows,
  isCloudIdMappingValue,
  readCloudIdsByLocalId,
} from './local-cloud-id-map'

test('asset mapping rows round-trip through the readers', () => {
  const rows = assetCloudIdMappingRows([{ localId: 'asset:1', cloudId: 'k' }], 5)

  expect(rows.map((row) => row.key)).toEqual(['cloud-id:asset:asset:1', 'local-id:asset:k'])
  expect(isCloudIdMappingValue(rows[0]?.value)).toBe(true)
  expect(rows[1]?.value).toBe('asset:1')
  expect(readCloudIdsByLocalId(rows, 'asset')).toEqual(new Map([['asset:1', 'k']]))
})
