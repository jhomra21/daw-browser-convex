import { describe, expect, test } from 'bun:test'
import { isDurableSharedTimelineOperationKind, parseDurableSharedTimelineOperation, parseSharedTimelineOperation, readSharedTimelineOperationTargets, type SharedTimelineOperation } from './shared-timeline-operations'
import { createDefaultArpeggiatorParams, createDefaultCompressorParams, createDefaultLimiterParams, createDefaultLoFiParams } from './effects-params'
import { createDefaultSpectralParams } from './spectral-params'
import type { JsonValue } from './json-value'

describe('shared timeline operations', () => {
  test('builds expanded MIDI clip creates while retaining note-only creates', () => {
    const expanded = parseSharedTimelineOperation({
      kind: 'clips.create',
      payload: {
        trackId: 'track-1',
        startSec: 0,
        duration: 1,
        clipKind: 'midi',
        midi: {
          wave: 'sine',
          inputChannel: 2,
          notes: [{ id: 'note-1', beat: 0, length: 1, pitch: 60, velocity: 0.5, channel: 2 }],
          cc: [{ id: 'cc-1', beat: 0, controller: 1, value: 0.5, channel: 2 }],
          pitchBends: [{ id: 'bend-1', beat: 0, value: 0.25, channel: 2 }],
          channelPressure: [{ id: 'pressure-1', beat: 0, value: 0.5, channel: 2 }],
          polyPressure: [{ id: 'poly-1', beat: 0, pitch: 60, value: 0.5, channel: 2 }],
          mappings: [{
            id: 'mapping-1',
            source: { kind: 'cc', controller: 1, channel: 2 },
            target: { parameterId: 'gain', effectInstanceId: 'effect-1' },
            outputMin: 0,
            outputMax: 1,
          }],
        },
      },
    })

    expect(expanded?.kind === 'clips.create' ? expanded.payload.midi : undefined).toMatchObject({
      inputChannel: 2,
      notes: [{ id: 'note-1', channel: 2 }],
      cc: [{ id: 'cc-1', channel: 2 }],
      pitchBends: [{ id: 'bend-1', channel: 2 }],
      channelPressure: [{ id: 'pressure-1', channel: 2 }],
      polyPressure: [{ id: 'poly-1', channel: 2 }],
      mappings: [{ id: 'mapping-1' }],
    })
    expect(parseSharedTimelineOperation({
      kind: 'clips.create',
      payload: {
        trackId: 'track-1', startSec: 0, duration: 1, clipKind: 'midi',
        midi: { wave: 'sine', notes: [{ beat: 0, length: 1, pitch: 60 }] },
      },
    })?.kind).toBe('clips.create')
  })

  test('accepts historical durable MIDI creates without relaxing new writes', () => {
    const legacy = {
      kind: 'clips.create',
      payload: {
        trackId: 'track-1',
        startSec: 0,
        duration: 1,
        clipKind: 'midi',
        midi: { wave: 'legacy-wave', gain: 4, notes: Array.from({ length: 501 }, (_, pitch) => ({ beat: pitch, length: 1, pitch: pitch % 128 })) },
      },
    }

    expect(parseSharedTimelineOperation(legacy)).toBeNull()
    expect(parseDurableSharedTimelineOperation(legacy)?.kind).toBe('clips.create')
  })
  test('accepts historical durable MIDI create-many entries without relaxing new writes', () => {
    const legacy = {
      kind: 'clips.createMany',
      payload: {
        items: [{
          trackId: 'track-1',
          startSec: 0,
          duration: 1,
          clipKind: 'midi',
          midi: { wave: 'custom-legacy', gain: 7, notes: [] },
        }],
      },
    }

    expect(parseSharedTimelineOperation(legacy)).toBeNull()
    expect(parseDurableSharedTimelineOperation(legacy)).toMatchObject({
      kind: 'clips.createMany',
      payload: { items: [{ midi: { wave: 'custom-legacy', gain: 7 } }] },
    })
  })
  test('parses fade operations and reports their clip target', () => {
    const operation = parseSharedTimelineOperation({
      kind: 'clips.setFades',
      payload: {
        clipId: 'clip-1',
        fades: { fadeInSec: 1, fadeOutSec: 2, fadeInCurve: 0.2, fadeOutCurve: -0.2 },
      },
    })

    expect(operation).toEqual({
      kind: 'clips.setFades',
      payload: {
        clipId: 'clip-1',
        fades: {
          fadeInStartSec: 0,
          fadeInSec: 1,
          fadeOutSec: 2,
          fadeOutEndSec: 0,
          fadeInCurve: 0.2,
          fadeOutCurve: -0.2,
          fadeInCurvePosition: 0.5,
          fadeOutCurvePosition: 0.5,
        },
      },
    })

    if (!operation) throw new Error('Expected fade operation to parse')
    expect(readSharedTimelineOperationTargets(operation).clipIds).toEqual(new Set(['clip-1']))
    expect(parseSharedTimelineOperation({
      kind: 'clips.setFades',
      payload: { clipId: 'clip-1', fades: { fadeInSec: 1 } },
    })).toBeNull()

    const full = parseSharedTimelineOperation({
      kind: 'clips.setFades',
      payload: {
        clipId: 'clip-1',
        fades: {
          fadeInStartSec: 0.2,
          fadeInSec: 1,
          fadeOutSec: 2,
          fadeOutEndSec: 0.3,
          fadeInCurve: 0.2,
          fadeOutCurve: -0.2,
          fadeInCurvePosition: 0.25,
          fadeOutCurvePosition: 0.75,
        },
      },
    })

    expect(full?.kind === 'clips.setFades' ? full.payload.fades : undefined).toEqual({
      fadeInStartSec: 0.2,
      fadeInSec: 1,
      fadeOutSec: 2,
      fadeOutEndSec: 0.3,
      fadeInCurve: 0.2,
      fadeOutCurve: -0.2,
      fadeInCurvePosition: 0.25,
      fadeOutCurvePosition: 0.75,
    })
  })

  test('parses strict durable MIDI and device-removal operations', () => {
    const midi = parseSharedTimelineOperation({
      kind: 'clips.setMidi',
      payload: {
        clipId: 'clip-1',
        operationId: 'midi-1',
        midi: {
          wave: 'sine',
          notes: [{ beat: 2, length: 1, pitch: 72 }, { beat: 0, length: 1, pitch: 60, velocity: 0.5 }],
        },
      },
    })

    expect(midi).toEqual({
      kind: 'clips.setMidi',
      payload: {
        clipId: 'clip-1',
        operationId: 'midi-1',
        midi: {
          wave: 'sine',
          notes: [
            { id: 'midi:note:[["beat",0],["channel",1],["length",1],["pitch",60],["velocity",0.5]]:0', beat: 0, length: 1, pitch: 60, velocity: 0.5, channel: 1 },
            { id: 'midi:note:[["beat",2],["channel",1],["length",1],["pitch",72]]:0', beat: 2, length: 1, pitch: 72, channel: 1 },
          ],
          cc: [],
          pitchBends: [],
          channelPressure: [],
          polyPressure: [],
          mappings: [],
        },
      },
    })

    if (!midi) throw new Error('Expected MIDI operation to parse')
    expect(readSharedTimelineOperationTargets(midi).clipIds).toEqual(new Set(['clip-1']))
    expect(parseSharedTimelineOperation({
      kind: 'clips.setMidi',
      payload: { clipId: 'clip-1', operationId: 'midi-1', midi: { wave: 'sine', notes: [] }, unexpected: true },
    })).toBeNull()

    const removeInstrument = parseSharedTimelineOperation({
      kind: 'instruments.removeTrackInstrument',
      payload: { trackId: 'track-1', operationId: 'instrument-remove-1' },
    })

    const removeArpeggiator = parseSharedTimelineOperation({
      kind: 'effects.removeArpeggiator',
      payload: { trackId: 'track-1', operationId: 'arp-remove-1' },
    })

    expect(removeInstrument).toEqual({
      kind: 'instruments.removeTrackInstrument',
      payload: { trackId: 'track-1', operationId: 'instrument-remove-1' },
    })
    expect(removeArpeggiator).toEqual({
      kind: 'effects.removeArpeggiator',
      payload: { trackId: 'track-1', operationId: 'arp-remove-1' },
    })
    expect(parseSharedTimelineOperation({
      kind: 'effects.removeArpeggiator',
      payload: { trackId: 'track-1', operationId: '', extra: true },
    })).toBeNull()
  })

  test('rejects supplied MIDI create payloads that exceed write limits', () => {
    const create = (midi: JsonValue) => parseSharedTimelineOperation({
      kind: 'clips.create',
      payload: {
        trackId: 'track-1',
        startSec: 0,
        duration: 1,
        clipKind: 'midi',
        midi,
      },
    })

    expect(create({
      wave: 'sine',
      notes: Array.from({ length: 501 }, (_, beat) => ({ beat, length: 1, pitch: 60 })),
    })).toBeNull()
    expect(create({
      wave: 'sine',
      notes: Array.from({ length: 500 }, (_, beat) => ({ beat, length: 1, pitch: 60 })),
      cc: [{ beat: 0, controller: 1, value: 0 }],
    })).toBeNull()
    expect(create({ wave: 'custom-legacy', gain: 7, notes: [] })).toBeNull()
    expect(create({ wave: '', gain: 7, notes: [] })).toBeNull()
    expect(create({ wave: 'sine', gain: 7, notes: [] })).toBeNull()
  })

  test('roundtrips synth parameters only with a durable instance identity', () => {
    const operation = {
      kind: 'effects.setSynthParams',
      payload: {
        trackId: 'track-1',
        instanceId: 'instrument:synth-1',
        params: { wave1: 'sine', wave2: 'square' },
      },
    }

    expect(parseSharedTimelineOperation(operation)).toMatchObject({
      kind: 'effects.setSynthParams',
      payload: {
        trackId: 'track-1',
        instanceId: 'instrument:synth-1',
        params: {
          version: 7,
          oscillators: [{ wave: 'sine' }, { wave: 'square' }],
        },
      },
    })
    expect(parseSharedTimelineOperation({
      kind: 'effects.setSynthParams',
      payload: { trackId: 'track-1', params: operation.payload.params },
    })).toBeNull()
  })

  test('rejects malformed synth operations while preserving complete legacy payloads', () => {
    expect(parseSharedTimelineOperation({
      kind: 'effects.setSynthParams',
      payload: {
        trackId: 'track-1',
        instanceId: 'instrument:synth-1',
        params: { version: 2, oscillators: [] },
      },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'effects.setSynthParams',
      payload: {
        trackId: 'track-1',
        instanceId: 'instrument:synth-1',
        params: { wave1: 'sine' },
      },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'instruments.setTrackInstrument',
      payload: {
        trackId: 'track-1',
        instrument: { kind: 'synth', instanceId: 'instrument:synth-1', params: { wave1: 'sine' } },
      },
    })).toBeNull()
  })

  test('roundtrips canonical utility and gate envelopes with required instance ids', () => {
    const utility = {
      kind: 'effects.setUtilityParams',
      payload: { trackId: 'track-1', instanceId: 'utility-1', params: { version: 1, state: { gainDb: 3 } } },
    }

    expect(parseSharedTimelineOperation(utility)).toEqual({
      kind: 'effects.setUtilityParams',
      payload: {
        trackId: 'track-1',
        instanceId: 'utility-1',
        params: {
          version: 1,
          state: {
            enabled: true, gainDb: 3, phaseLeft: false, phaseRight: false, inputMode: 'stereo',
            balance: 0, width: 1, matrix: 'stereo', channelMode: 'both', dcBlock: false, mute: false, widthMode: 'stereo', midSide: 0,
            bassMono: false, bassMonoHz: 120, bassMonoAudition: false,
          },
        },
      },
    })
    expect(parseSharedTimelineOperation({
      kind: 'effects.setGateParams',
      payload: { trackId: 'track-1', instanceId: '', params: { version: 1, state: {} } },
    })).toBeNull()
  })

  test('roundtrips normalized modulation envelopes with exact instance identities', () => {
    const first = parseSharedTimelineOperation({
      kind: 'effects.setModulationParams',
      payload: {
        trackId: 'track-1',
        effect: 'autofilter',
        instanceId: 'autofilter-a',
        params: { version: 1, state: { cutoffHz: 740, envelope: { amount: 0.4 }, lfo: { rateHz: 2 } } },
      },
    })

    const second = parseSharedTimelineOperation({
      kind: 'effects.setModulationParams',
      payload: {
        trackId: 'track-1',
        effect: 'autofilter',
        instanceId: 'autofilter-b',
        params: { version: 1, state: { cutoffHz: 2400 } },
      },
    })

    expect(first?.kind === 'effects.setModulationParams' ? first.payload.instanceId : undefined).toBe('autofilter-a')
    expect(second?.kind === 'effects.setModulationParams' ? second.payload.instanceId : undefined).toBe('autofilter-b')
    expect(first).not.toEqual(second)

    if (!first) throw new Error('Expected autofilter operation to parse')
    expect(readSharedTimelineOperationTargets(first)).toEqual({
      trackIds: new Set(['track-1']),
      clipIds: new Set(),
    })
    expect(parseSharedTimelineOperation({
      kind: 'effects.setMasterModulationParams',
      payload: {
        effect: 'ensemble',
        instanceId: 'ensemble-1',
        params: { version: 1, state: { voices: 6, spread: 0.8 } },
      },
    })).toMatchObject({
      kind: 'effects.setMasterModulationParams',
      payload: { effect: 'ensemble', instanceId: 'ensemble-1', params: { version: 1 } },
    })
  })

  test('rejects malformed or ambiguous modulation persistence operations', () => {
    expect(parseSharedTimelineOperation({
      kind: 'effects.setModulationParams',
      payload: { trackId: 'track-1', effect: 'chorus', instanceId: '', params: { version: 1, state: {} } },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'effects.setModulationParams',
      payload: { trackId: 'track-1', effect: 'chorus', instanceId: 'fx-1', params: { state: {} } },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'effects.setModulationParams',
      payload: { trackId: 'track-1', effect: 'unknown', instanceId: 'fx-1', params: { version: 1, state: {} } },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'effects.setModulationParams',
      payload: { trackId: 'track-1', instanceId: 'fx-1', params: { version: 1, state: {} } },
    })).toBeNull()
  })

  test('roundtrips spectral instances while keeping topology parameters state-only', () => {
    const operation = {
      kind: 'effects.setSpectralParams',
      payload: {
        trackId: 'track-1',
        instanceId: 'spectral-1',
        params: {
          version: 1,
          state: {
            fftSize: 4096,
            overlap: 2,
            mode: 'shift-blur',
            mix: 0.4,
          },
        },
      },
    }

    expect(parseSharedTimelineOperation(operation)).toEqual({
      kind: 'effects.setSpectralParams',
      payload: {
        trackId: 'track-1',
        instanceId: 'spectral-1',
        params: {
          version: 1,
          state: {
            enabled: true,
            fftSize: 4096,
            overlap: 2,
            mode: 'shift-blur',
            freeze: 0,
            gateThresholdDb: -60,
            gateAttackMs: 10,
            gateReleaseMs: 100,
            morph: 0,
            binShift: 0,
            blur: 0,
            harmonicPercussiveBalance: 0,
            noiseReduction: 0,
            noiseFloorDb: -30,
            profileLearn: 0,
            mix: 0.4,
          },
        },
      },
    })
    expect(parseSharedTimelineOperation({
      kind: 'effects.setMasterSpectralParams',
      payload: { instanceId: '', params: { version: 1, state: {} } },
    })).toBeNull()
  })

  test('roundtrips exact external sidechain routes', () => {
    const operation: SharedTimelineOperation = {
      kind: 'sidechains.setRoute',
      payload: {
        projectId: 'project-1',
        sourceTrackId: 'source',
        targetTrackId: 'target',
        effectInstanceId: 'compressor-2',
      },
    }

    expect(parseSharedTimelineOperation(operation)).toEqual(operation)
    expect(readSharedTimelineOperationTargets(operation)).toEqual({
      trackIds: new Set(['source', 'target']),
      clipIds: new Set(),
    })
    expect(parseSharedTimelineOperation({
      kind: 'sidechains.setRoute',
      payload: { projectId: 'project-1', sourceTrackId: 'source', targetTrackId: 'target', effectInstanceId: '' },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'sidechains.removeRoute',
      payload: { projectId: 'project-1', targetTrackId: 'target', effectInstanceId: 'compressor-2' },
    })).toEqual({
      kind: 'sidechains.removeRoute',
      payload: { projectId: 'project-1', targetTrackId: 'target', effectInstanceId: 'compressor-2' },
    })
    expect(readSharedTimelineOperationTargets({
      kind: 'sidechains.removeRoute',
      payload: { projectId: 'project-1', targetTrackId: 'target', effectInstanceId: 'compressor-2' },
    })).toEqual({ trackIds: new Set(['target']), clipIds: new Set() })
  })

  test('preserves null group ids for clear-group operations', () => {
    expect(parseSharedTimelineOperation({
      kind: 'tracks.setGroup',
      payload: { trackId: 'track-1', groupId: null },
    })).toEqual({
      kind: 'tracks.setGroup',
      payload: { trackId: 'track-1', groupId: null },
    })
  })

  test('preserves name, color, and collapsed state on track create operations', () => {
    expect(parseSharedTimelineOperation({
      kind: 'tracks.create',
      payload: { name: 'Named group', index: 2, kind: 'audio', channelRole: 'group', collapsed: true, color: '#22c55e', operationId: 'op-1' },
    })).toEqual({
      kind: 'tracks.create',
      payload: { name: 'Named group', index: 2, kind: 'audio', channelRole: 'group', collapsed: true, color: '#22c55e', operationId: 'op-1' },
    })

    const expanded = parseSharedTimelineOperation({
      kind: 'tracks.create',
      payload: { index: 2, kind: 'audio', channelRole: 'track', collapsed: false, operationId: 'op-2' },
    })

    expect(expanded?.kind === 'tracks.create' ? expanded.payload.collapsed : undefined).toBe(false)
  })

  test('accepts only valid clip colors', () => {
    expect(parseSharedTimelineOperation({
      kind: 'clips.setColor',
      payload: { clipId: 'clip-1', color: '#22c55e' },
    })).toEqual({
      kind: 'clips.setColor',
      payload: { clipId: 'clip-1', color: '#22c55e' },
    })
    expect(parseSharedTimelineOperation({
      kind: 'clips.setColor',
      payload: { clipId: 'clip-1', color: 'clip-midi' },
    })).toEqual({
      kind: 'clips.setColor',
      payload: { clipId: 'clip-1', color: 'clip-midi' },
    })
    expect(parseSharedTimelineOperation({
      kind: 'clips.setColor',
      payload: { clipId: 'clip-1', color: 'timeline-surface' },
    })).toBeNull()
  })

  test('rejects invalid clip colors in batch color operations', () => {
    expect(parseSharedTimelineOperation({
      kind: 'tracks.applyColorBatch',
      payload: {
        trackUpdates: [],
        clipUpdates: [{ clipId: 'clip-1', color: '#22c55e' }],
      },
    })).toEqual({
      kind: 'tracks.applyColorBatch',
      payload: {
        trackUpdates: [],
        clipUpdates: [{ clipId: 'clip-1', color: '#22c55e' }],
      },
    })
    expect(parseSharedTimelineOperation({
      kind: 'tracks.applyColorBatch',
      payload: {
        trackUpdates: [],
        clipUpdates: [{ clipId: 'clip-1', color: 'timeline-surface' }],
      },
    })).toBeNull()
  })

  test('rejects malformed effect metadata when restoring a dissolved group', () => {
    const payload: Extract<SharedTimelineOperation, { kind: 'tracks.restoreUngroup' }>['payload'] = {
      group: { name: 'Restored group', index: 1, volume: 0.8, sends: [] },
      children: [{ trackId: 'track-1', outputToGroup: true }],
      effects: [{
        type: 'arpeggiator',
        params: createDefaultArpeggiatorParams(),
      }],
      automation: [],
    }

    expect(parseSharedTimelineOperation({
      kind: 'tracks.restoreUngroup',
      payload,
    })).toEqual({ kind: 'tracks.restoreUngroup', payload })
    expect(parseSharedTimelineOperation({
      kind: 'tracks.restoreUngroup',
      payload: {
        ...payload,
        effects: [{
          type: 'arpeggiator',
          index: '0',
          params: createDefaultArpeggiatorParams(),
        }],
      },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'tracks.restoreUngroup',
      payload: {
        ...payload,
        effects: [{ type: 'arpeggiator', params: {} }],
      },
    })).toBeNull()
  })

  test('parses restored sidechain endpoints and rejects malformed routes', () => {
    const payload: Extract<SharedTimelineOperation, { kind: 'tracks.restoreUngroup' }>['payload'] = {
      group: { index: 1, volume: 0.8, sends: [] },
      children: [{ trackId: 'track-1', outputToGroup: true }],
      effects: [],
      automation: [],
      sidechainRoutes: [{
        sourceTrackId: 'track-1',
        effectInstanceId: 'compressor-restored-group',
      }],
    }

    expect(parseSharedTimelineOperation({
      kind: 'tracks.restoreUngroup',
      payload,
    })).toEqual({ kind: 'tracks.restoreUngroup', payload })
    expect(parseSharedTimelineOperation({
      kind: 'tracks.restoreUngroup',
      payload: {
        ...payload,
        sidechainRoutes: [{
          sourceTrackId: 'track-1',
          effectInstanceId: 42,
        }],
      },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'tracks.restoreUngroup',
      payload: {
        ...payload,
        sidechainRoutes: [{
          effectInstanceId: 'self-route',
        }],
      },
    })).toBeNull()
  })

  test('preserves ungroup operation identities for durable retries', () => {
    const operation = parseSharedTimelineOperation({
      kind: 'tracks.ungroup',
      payload: { groupId: 'group-1', operationId: 'operation-1' },
    })

    expect(operation).toEqual({
      kind: 'tracks.ungroup',
      payload: { groupId: 'group-1', operationId: 'operation-1' },
    })

    if (!operation) throw new Error('Expected tracks.ungroup operation to parse')
    expect(readSharedTimelineOperationTargets(operation).trackIds.size).toBe(0)
  })

  test('restores every canonical audio effect kind through ungroup and chain payloads', () => {
    const limiter = { version: 1, state: createDefaultLimiterParams() }
    const lofi = { version: 1, state: createDefaultLoFiParams() }
    const spectral = { version: 1, state: createDefaultSpectralParams() }

    const ungroup = parseSharedTimelineOperation({
      kind: 'tracks.restoreUngroup',
      payload: {
        group: { index: 1, volume: 1, sends: [] },
        children: [],
        effects: [
          { type: 'limiter', instanceId: 'limiter-1', index: 0, params: limiter },
          { type: 'lofi', instanceId: 'lofi-1', index: 1, params: lofi },
          { type: 'spectral', instanceId: 'spectral-1', index: 2, params: spectral },
        ],
        automation: [],
      },
    })

    expect(ungroup?.kind).toBe('tracks.restoreUngroup')

    const restored = parseSharedTimelineOperation({
      kind: 'effects.restoreChain',
      payload: {
        trackId: 'track-1',
        operationId: 'restore-1',
        audioEffects: [
          { id: 'limiter-1', kind: 'limiter', params: limiter },
          { id: 'lofi-1', kind: 'lofi', params: lofi },
          { id: 'spectral-1', kind: 'spectral', params: spectral },
        ],
      },
    })

    expect(restored).toEqual({
      kind: 'effects.restoreChain',
      payload: {
        trackId: 'track-1',
        operationId: 'restore-1',
        audioEffects: [
          { id: 'limiter-1', kind: 'limiter', params: limiter },
          { id: 'lofi-1', kind: 'lofi', params: lofi },
          { id: 'spectral-1', kind: 'spectral', params: spectral },
        ],
      },
    })
    expect(parseSharedTimelineOperation({
      kind: 'effects.restoreChain',
      payload: {
        trackId: 'track-1',
        operationId: 'restore-1',
        audioEffects: [{ id: 'unknown-1', kind: 'unknown', params: limiter }],
      },
    })).toBeNull()
    expect(parseSharedTimelineOperation({
      kind: 'tracks.restoreUngroup',
      payload: {
        group: { index: 1, volume: 1, sends: [] },
        children: [],
        effects: [{ type: 'limiter', instanceId: 'limiter-1', index: 0, params: { version: 2, state: {} } }],
        automation: [],
      },
    })).toBeNull()
  })

  describe('params version', () => {
    const compressor = { ...createDefaultCompressorParams(), autoMakeup: true }
    const limiter = { version: 1, state: createDefaultLimiterParams() }

    test('carries the version a client wrote with and keeps Auto Makeup', () => {
      expect(parseSharedTimelineOperation({ kind: 'effects.setCompressorParams', payload: { trackId: 'track-1', instanceId: 'comp-1', params: compressor, paramsVersion: 2 } })).toEqual({
        kind: 'effects.setCompressorParams',
        payload: { trackId: 'track-1', instanceId: 'comp-1', params: compressor, paramsVersion: 2 },
      })
      expect(parseSharedTimelineOperation({ kind: 'effects.setMasterLimiterParams', payload: { instanceId: 'lim-1', params: limiter, paramsVersion: 1 } })).toMatchObject({
        kind: 'effects.setMasterLimiterParams',
        payload: { instanceId: 'lim-1', paramsVersion: 1 },
      })
      expect(parseSharedTimelineOperation({ kind: 'effects.setCompressorParams', payload: { trackId: 'track-1', instanceId: 'comp-1', params: compressor } })).toMatchObject({
        payload: { paramsVersion: undefined },
      })
    })

    test('carries the version of each restored effect', () => {
      const restored = parseSharedTimelineOperation({
        kind: 'effects.restoreChain',
        payload: { trackId: 'track-1', operationId: 'restore-1', audioEffects: [{ id: 'comp-1', kind: 'compressor', params: compressor, paramsVersion: 1 }] },
      })

      expect(restored).toMatchObject({ payload: { audioEffects: [{ id: 'comp-1', paramsVersion: 1 }] } })

      const ungroup = parseSharedTimelineOperation({
        kind: 'tracks.restoreUngroup',
        payload: { group: { index: 0, volume: 1, sends: [] }, children: [], effects: [{ type: 'compressor', instanceId: 'comp-1', index: 0, params: compressor, paramsVersion: 1 }], automation: [] },
      })

      expect(ungroup).toMatchObject({ payload: { effects: [{ instanceId: 'comp-1', paramsVersion: 1 }] } })
    })

    test('rejects a version that is not a whole number from 1', () => {
      for (const paramsVersion of [0, -1, 1.5, '2', null]) {
        expect(parseSharedTimelineOperation({ kind: 'effects.setCompressorParams', payload: { trackId: 'track-1', instanceId: 'comp-1', params: compressor, paramsVersion } })).toBeNull()
        expect(parseSharedTimelineOperation({ kind: 'effects.setMasterLimiterParams', payload: { instanceId: 'lim-1', params: limiter, paramsVersion } })).toBeNull()
        expect(parseSharedTimelineOperation({ kind: 'effects.restoreChain', payload: { trackId: 'track-1', operationId: 'restore-1', audioEffects: [{ id: 'comp-1', kind: 'compressor', params: compressor, paramsVersion }] } })).toBeNull()
      }
    })
  })
})

describe('clips.split', () => {
  const create = { trackId: 'track-1', startSec: 5, duration: 5, clipKind: 'midi', midi: { wave: 'sine', notes: [] } }
  const timing = { clipId: 'clip-1', startSec: 2, duration: 3 }
  const expected = { startSec: 2, duration: 8 }

  test('parses the creates and the trim of every split and names the tracks and clips it touches', () => {
    const operation = parseSharedTimelineOperation({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [{ timing, expected, creates: [create] }] } })

    expect(operation).toMatchObject({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [{ timing: { clipId: 'clip-1', startSec: 2, duration: 3 }, creates: [{ trackId: 'track-1', startSec: 5 }] }] } })

    if (!operation) throw new Error('Expected the split to parse')
    const targets = readSharedTimelineOperationTargets(operation)
    expect([...targets.trackIds]).toEqual(['track-1'])
    expect([...targets.clipIds]).toEqual(['clip-1'])
  })

  test('rejects a split without an operation id, without splits, or with a malformed part', () => {
    expect(parseSharedTimelineOperation({ kind: 'clips.split', payload: { splits: [{ timing, expected, creates: [create] }] } })).toBeNull()
    expect(parseSharedTimelineOperation({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [] } })).toBeNull()
    expect(parseSharedTimelineOperation({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [{ timing: { clipId: 'clip-1' }, expected, creates: [create] }] } })).toBeNull()
    expect(parseSharedTimelineOperation({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [{ timing, expected, creates: [{ startSec: 1 }] }] } })).toBeNull()
  })
})

describe('clips.split review fixes', () => {
  const create = { trackId: 'track-1', startSec: 5, duration: 5, clipKind: 'midi', midi: { wave: 'sine', notes: [] } }
  const timing = { clipId: 'clip-1', startSec: 2, duration: 3 }
  const expected = { startSec: 2, duration: 8 }

  test('is queued in the durable outbox under its own operation id', () => {
    expect(isDurableSharedTimelineOperationKind('clips.split')).toBe(true)
    expect(parseDurableSharedTimelineOperation({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [{ timing, expected, creates: [create] }] } })).toMatchObject({ kind: 'clips.split' })
  })

  test('rejects a split with no right half, or without the bounds it expects the clip to have', () => {
    expect(parseSharedTimelineOperation({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [{ timing, expected, creates: [] }] } })).toBeNull()
    expect(parseSharedTimelineOperation({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [{ timing, creates: [create] }] } })).toBeNull()
  })

  test('drops a nested create operation id and keeps the expected bounds', () => {
    const operation = parseSharedTimelineOperation({ kind: 'clips.split', payload: { operationId: 'op-1', splits: [{ timing, expected, creates: [{ ...create, operationId: 'nested' }] }] } })

    if (operation?.kind !== 'clips.split') throw new Error('Expected the split to parse')
    expect(operation.payload.splits[0]?.creates[0]?.operationId).toBeUndefined()
    expect(operation.payload.splits[0]?.expected).toEqual(expected)
  })
})

describe('per-send writer', () => {
  test('carries an optional tap and rejects an unknown one', () => {
    const send = (tap?: string) => parseSharedTimelineOperation({
      kind: 'tracks.setSendAmount',
      payload: tap === undefined ? { trackId: 't', targetId: 'r', amount: 0.5 } : { trackId: 't', targetId: 'r', amount: 0.5, tap },
    })

    expect(send('pre-fx')).toEqual({ kind: 'tracks.setSendAmount', payload: { trackId: 't', targetId: 'r', amount: 0.5, tap: 'pre-fx' } })
    expect(send()).toMatchObject({ payload: { amount: 0.5 } })
    expect(send('loud')).toBeNull()
  })
})

describe('clips.consolidate', () => {
  const create = { trackId: 'track-1', startSec: 2, duration: 6, clipKind: 'midi', midi: { wave: 'sine', notes: [] } }
  const source = (clipId: string) => ({ clipId, startSec: 2, duration: 2, midiDigest: 'digest' })
  const consolidation = { creates: [create], sources: [source('clip-1'), source('clip-2')] }

  test('parses the creates and the removed clips and names the tracks and clips it touches', () => {
    const operation = parseSharedTimelineOperation({ kind: 'clips.consolidate', payload: { operationId: 'op-1', consolidations: [consolidation] } })

    expect(operation).toMatchObject({ kind: 'clips.consolidate', payload: { operationId: 'op-1', consolidations: [{ sources: [{ clipId: 'clip-1', midiDigest: 'digest' }, { clipId: 'clip-2' }], creates: [{ trackId: 'track-1', startSec: 2 }] }] } })

    if (!operation) throw new Error('Expected the consolidate to parse')
    const targets = readSharedTimelineOperationTargets(operation)
    expect([...targets.trackIds]).toEqual(['track-1'])
    expect([...targets.clipIds]).toEqual(['clip-1', 'clip-2'])
  })

  test('rejects a source without its planned timing or MIDI digest', () => {
    const parse = (sources: JsonValue[]) => parseSharedTimelineOperation({ kind: 'clips.consolidate', payload: { operationId: 'op-1', consolidations: [{ creates: [create], sources }] } })

    expect(parse([{ clipId: 'clip-1', startSec: 2, duration: 2 }])).toBeNull()
    expect(parse([{ clipId: 'clip-1', duration: 2, midiDigest: 'digest' }])).toBeNull()
    expect(parse([{ ...source('clip-1'), midiOffsetBeats: 'x' }])).toBeNull()
    expect(parse([{ ...source('clip-1'), midiOffsetBeats: 1 }])).not.toBeNull()
    expect(parse([{ ...source('clip-1'), name: 1 }])).toBeNull()
    expect(parse([{ ...source('clip-1'), color: 1 }])).toBeNull()
    expect(parse([{ ...source('clip-1'), name: 'Take', color: '#123456' }])).toMatchObject({ payload: { consolidations: [{ sources: [{ name: 'Take', color: '#123456' }] }] } })
  })

  test('rejects a consolidate without an operation id, without anything to remove or create, or with a malformed create', () => {
    expect(parseSharedTimelineOperation({ kind: 'clips.consolidate', payload: { consolidations: [consolidation] } })).toBeNull()
    expect(parseSharedTimelineOperation({ kind: 'clips.consolidate', payload: { operationId: 'op-1', consolidations: [] } })).toBeNull()
    expect(parseSharedTimelineOperation({ kind: 'clips.consolidate', payload: { operationId: 'op-1', consolidations: [{ creates: [create], sources: [] }] } })).toBeNull()
    expect(parseSharedTimelineOperation({ kind: 'clips.consolidate', payload: { operationId: 'op-1', consolidations: [{ creates: [], sources: [source('clip-1')] }] } })).toBeNull()
    expect(parseSharedTimelineOperation({ kind: 'clips.consolidate', payload: { operationId: 'op-1', consolidations: [{ creates: [{ startSec: 1 }], sources: [source('clip-1')] }] } })).toBeNull()
  })
})
