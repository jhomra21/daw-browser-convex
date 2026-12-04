import { expect, test } from 'bun:test'
import { buildProjectSampleInventory, normalizeDefaultSampleCatalogItem, readAudioSourceMetadata } from './useProjectSamples'

const cloudRow = (assetKey: string, sourceKind: string) => ({
  assetKey,
  sourceKind,
  url: `/api/samples/project-1/${assetKey}`,
  name: assetKey,
  duration: 5.8,
  sampleRate: 48_000,
  channelCount: 2,
  ownerUserId: 'user-1',
  createdAt: 1,
})

test('cloud sample inventory leaves a Track Freeze render out of the sample list without failing', () => {
  const inventory = buildProjectSampleInventory([cloudRow('kick', 'upload'), cloudRow('freeze-render', 'freeze')])

  expect(inventory.map((item) => item.assetKey)).toEqual(['kick'])
})

test('cloud sample inventory still rejects a malformed non-freeze row', () => {
  expect(() => buildProjectSampleInventory([cloudRow('bad', 'mystery')])).toThrow('Invalid sample inventory row')
})

test('local sample inventory preserves authoritative mono channel metadata', () => {
  expect(readAudioSourceMetadata({
    id: 'asset:mono',
    durationSec: 408,
    sampleRate: 48_000,
    channelCount: 1,
  })).toEqual({
    durationSec: 408,
    sampleRate: 48_000,
    channelCount: 1,
  })
})

test('local sample inventory omits incomplete source metadata', () => {
  expect(readAudioSourceMetadata({
    id: 'asset:incomplete',
    durationSec: 408,
    sampleRate: 48_000,
  })).toBeUndefined()
})

test('default sample catalog items use normalized media URLs for metadata and playback', () => {
  expect(normalizeDefaultSampleCatalogItem({
    key: 'default/Kick.wav',
    assetKey: 'asset:default:default/Kick.wav',
    sourceKind: 'url',
    url: '/api/default-sample?key=default%2FKick.wav',
    name: 'Kick.wav',
  }, (value) => `https://api.example.test${value}`)).toMatchObject({
    url: 'https://api.example.test/api/default-sample?key=default%2FKick.wav',
  })
})

test('default sample catalog items reject unavailable media URLs', () => {
  expect(() => normalizeDefaultSampleCatalogItem({
    key: 'default/Kick.wav',
    assetKey: 'asset:default:default/Kick.wav',
    sourceKind: 'url',
    url: '/api/default-sample?key=default%2FKick.wav',
    name: 'Kick.wav',
  }, () => null)).toThrow('Invalid default sample URL')
})
