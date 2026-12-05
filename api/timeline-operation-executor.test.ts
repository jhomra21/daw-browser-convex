import { expect, test } from 'bun:test'
import { parseSharedTimelineOperation } from '@daw-browser/shared'

import { buildClipFadesMutationArgs, buildClipMidiMutationArgs, buildRestoreChainMutationArgs, buildTrackCreateMutationArgs, classifyBulkClipDeleteError } from './timeline-operation-executor'

test('forwards a parsed restore-chain payload without transport-only fields', () => {
  const operation = parseSharedTimelineOperation({
    kind: 'effects.restoreChain',
    payload: {
      trackId: 'track-1',
      operationId: 'restore-1',
      audioEffects: [{
        id: 'limiter-1',
        kind: 'limiter',
        params: { version: 1, state: {} },
      }],
    },
  })

  if (!operation || operation.kind !== 'effects.restoreChain') {
    throw new Error('Expected restore-chain operation to parse')
  }

  expect(buildRestoreChainMutationArgs('project-1', operation.payload)).toEqual({
    projectId: 'project-1',
    trackId: 'track-1',
    operationId: 'restore-1',
    audioEffects: [{
      id: 'limiter-1',
      kind: 'limiter',
      params: {
        version: 1,
        state: {
          enabled: true,
          gainDb: 0,
          ceilingDbtp: -1,
          releaseMs: 100,
          autoRelease: false,
          lookaheadMs: 3,
          link: 1,
        },
      },
    }],
  })
})

test('forwards the params version of each restored effect', () => {
  const operation = parseSharedTimelineOperation({
    kind: 'effects.restoreChain',
    payload: {
      trackId: 'track-1',
      operationId: 'restore-1',
      audioEffects: [{ id: 'limiter-1', kind: 'limiter', params: { version: 1, state: {} }, paramsVersion: 1 }],
    },
  })

  if (!operation || operation.kind !== 'effects.restoreChain') {
    throw new Error('Expected restore-chain operation to parse')
  }

  expect(buildRestoreChainMutationArgs('project-1', operation.payload).audioEffects.map((effect) => effect.paramsVersion)).toEqual([1])
})

test('forwards name and collapsed state when creating a track', () => {
  const operation = parseSharedTimelineOperation({
    kind: 'tracks.create',
    payload: {
      name: 'Named return',
      index: 2,
      kind: 'audio',
      channelRole: 'return',
      collapsed: false,
      color: '#22c55e',
      operationId: 'create-1',
    },
  })

  if (!operation || operation.kind !== 'tracks.create') {
    throw new Error('Expected track-create operation to parse')
  }

  expect(buildTrackCreateMutationArgs('project-1', operation.payload)).toEqual({
    projectId: 'project-1',
    name: 'Named return',
    index: 2,
    kind: 'audio',
    channelRole: 'return',
    collapsed: false,
    color: '#22c55e',
    operationId: 'create-1',
  })
})

test('forwards a parsed fade operation to the clips.setFades mutation', () => {
  const operation = parseSharedTimelineOperation({
    kind: 'clips.setFades',
    payload: {
      clipId: 'clip-1',
      fades: {
        fadeInSec: 1,
        fadeOutSec: 2,
        fadeInCurve: 0.5,
        fadeOutCurve: -0.5,
      },
    },
  })

  if (!operation || operation.kind !== 'clips.setFades') {
    throw new Error('Expected clip-fades operation to parse')
  }

  const expected: ReturnType<typeof buildClipFadesMutationArgs> = {
    clipId: 'clip-1',
    fades: {
      fadeInStartSec: 0,
      fadeInSec: 1,
      fadeOutSec: 2,
      fadeOutEndSec: 0,
      fadeInCurve: 0.5,
      fadeOutCurve: -0.5,
      fadeInCurvePosition: 0.5,
      fadeOutCurvePosition: 0.5,
    },
  }

  expect(buildClipFadesMutationArgs(operation.payload)).toEqual(expected)
})

test('forwards a parsed durable MIDI operation to the server mutation', () => {
  const operation = parseSharedTimelineOperation({
    kind: 'clips.setMidi',
    payload: {
      clipId: 'clip-1',
      operationId: 'midi-1',
      midi: { wave: 'sine', notes: [{ beat: 0, length: 1, pitch: 60 }] },
    },
  })

  if (!operation || operation.kind !== 'clips.setMidi') throw new Error('Expected MIDI operation to parse')
  expect(buildClipMidiMutationArgs('project-1', operation.payload)).toEqual({
    projectId: 'project-1',
    clipId: 'clip-1',
    operationId: 'midi-1',
    midi: {
      wave: 'sine',
      notes: [{ id: 'midi:note:[["beat",0],["channel",1],["length",1],["pitch",60]]:0', beat: 0, length: 1, pitch: 60, channel: 1 }],
      cc: [],
      pitchBends: [],
      channelPressure: [],
      polyPressure: [],
      mappings: [],
    },
  })
})

test('classifies typed forbidden and validation errors, including wrapped ones', () => {
  const forbidden = { version: 'v1', code: 'forbidden', message: 'Actor cannot delete clips on a locked track.' }
  const wrapped = new Error('Convex request failed')
  wrapped.cause = { data: forbidden }
  expect(classifyBulkClipDeleteError(wrapped)).toMatchObject({ status: 403, message: forbidden.message })
  expect(classifyBulkClipDeleteError({ data: { ...forbidden, code: 'validation', message: 'Clip deletion requires at least one clip.' } })).toMatchObject({
    status: 400,
  })
  expect(classifyBulkClipDeleteError(new Error('Actor cannot delete one or more clips.'))).toBeUndefined()
})

test('a stale plan is a permanent refusal that keeps its message for the user', () => {
  const stale = { version: 'v1', code: 'revision-conflict', message: 'The clips changed since Consolidate was planned. Try again.' }

  expect(classifyBulkClipDeleteError({ data: stale })).toMatchObject({ status: 400, message: stale.message })
})
