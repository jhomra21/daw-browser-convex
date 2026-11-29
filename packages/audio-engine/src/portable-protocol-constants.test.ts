import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import { audioCoreMaxDrumRackZones, audioCoreMaxSamplerZones } from '../../audio-core-contract/src/index'
import { nativeAudioHostMaximumInstalledAssets } from '../../desktop-protocol/src/native-audio-host'
import {
  portableWasmMaxAssets,
  portableWasmMaxPendingEvents,
  portableWasmPagedPageFrames,
  portableWasmProtocolVersion,
} from './portable-wasm-protocol'
import { audioCoreWasmAbiVersion } from '../../audio-core-wasm/src/index'

const publicRoot = resolve(import.meta.dir, '../../../public')

test('the generated portable protocol constants module is current', () => {
  const output = Bun.spawnSync({
    cmd: ['bun', 'packages/audio-engine/scripts/generate-portable-protocol-constants.ts', '--check'],
    cwd: resolve(import.meta.dir, '../../..'),
    stderr: 'pipe',
  })

  expect(output.stderr.toString()).toBe('')
  expect(output.exitCode).toBe(0)
})

// The worklet host is a certification-pinned file that cannot import the generated module, so its literals are compared here.
test('the portable worklet host keeps the TypeScript protocol numbers', async () => {
  const source = await Bun.file(resolve(publicRoot, 'audio-worklets/daw-portable-audio-core-host-v2.js')).text()
  const literal = (name: string) => Number(new RegExp(`^const ${name} = (\\d+)$`, 'm').exec(source)?.[1])

  expect(literal('PROTOCOL_VERSION')).toBe(portableWasmProtocolVersion)
  expect(literal('ABI_VERSION')).toBe(audioCoreWasmAbiVersion)
  expect(literal('PAGED_PAGE_FRAMES')).toBe(portableWasmPagedPageFrames)
  expect(literal('MAX_PROCESSOR_EVENTS')).toBe(portableWasmMaxPendingEvents)
})

// One number per limit across the core, the wasm worklet host, the native host and the TypeScript contracts: a limit raised in one place
// and not the others would fail a 128-pad rack in the layer that was left behind.
test('the asset and zone limits agree across the core, both hosts and the contract', async () => {
  const header = await Bun.file(resolve(publicRoot, '../native/audio-core/include/daw/audio_core.h')).text()
  const worklet = await Bun.file(resolve(publicRoot, 'audio-worklets/daw-portable-audio-core-host-v2.js')).text()
  const define = (name: string) => Number(new RegExp(`^#define ${name} (\\d+)u`, 'm').exec(header)?.[1])
  const coreAssets = define('DAW_AUDIO_CORE_MAX_ASSETS')

  expect(coreAssets).toBe(256)
  expect(portableWasmMaxAssets).toBe(coreAssets)
  expect(nativeAudioHostMaximumInstalledAssets).toBe(coreAssets)
  expect(/state\.zones\.length > \(state\.kind === 'drum-rack' \? (\d+) : (\d+)\)/.exec(worklet)?.slice(1).map(Number)).toEqual([audioCoreMaxDrumRackZones, audioCoreMaxSamplerZones])
  expect(Number(/graph_initialize_planar\(this\.sampleRate, message\.maxFramesPerBlock, MAX_INPUT_BUSES, CHANNEL_COUNT, (\d+)\)/.exec(worklet)?.[1])).toBe(coreAssets)
  expect(define('DAW_AUDIO_CORE_MAX_SAMPLE_ZONES')).toBe(audioCoreMaxDrumRackZones)
  expect(define('DAW_AUDIO_CORE_MAX_SAMPLER_ZONES')).toBe(audioCoreMaxSamplerZones)
  expect([audioCoreMaxSamplerZones, audioCoreMaxDrumRackZones]).toEqual([32, 128])
})
