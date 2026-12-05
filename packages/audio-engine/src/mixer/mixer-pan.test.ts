import { expect, test } from 'bun:test'
import { automationTargetKey, type AutomationEnvelope } from '@daw-browser/shared'
import { createMixerChannels } from './channels'
import { createPortableGraphSnapshot } from './graph-contract'
import { resolveMixerGraph } from './resolve-routing'
import { compilePortableSessionInput } from '../portable-session-compiler'
import { portableParameterTarget } from '../portable-automation-schedule'

const resolved = () => resolveMixerGraph({
  channels: createMixerChannels([
    { id: 'audio', kind: 'audio', name: 'Audio', clips: [], volume: 1, pan: -0.5, outputTargetId: 'group' },
    { id: 'group', channelRole: 'group', name: 'Group', clips: [], volume: 1, pan: 0.25 },
    { id: 'return', channelRole: 'return', name: 'Return', clips: [], volume: 1, pan: 1 },
    { id: 'centred', kind: 'audio', name: 'Centred', clips: [], volume: 1 },
  ]),
})

test('a track, group and return carry their pan into the portable graph; the master stays centred', () => {
  const snapshot = createPortableGraphSnapshot({ graph: resolved(), revision: 1, sampleRate: 48_000 })
  const pan = (id: string) => snapshot.nodes.find((node) => node.id === id)?.mixer?.pan

  expect({ audio: pan('audio'), group: pan('group'), return: pan('return'), centred: pan('centred'), master: pan(snapshot.masterNodeId) })
    .toEqual({ audio: -0.5, group: 0.25, return: 1, centred: 0, master: 0 })
})

test('the portable session compiler carries pan in each channel mixer state', () => {
  const compilation = compilePortableSessionInput({
    mixer: resolved(),
    fx: { masterFxInstances: [], trackFx: {} },
    automationEnvelopes: [],
  })

  expect(compilation.mixers.map((mixer) => mixer.pan)).toEqual([-0.5, 0.25, 1, 0])
})

test('a pan automation lane drives the mixer.pan parameter of its track', () => {
  const target = { kind: 'track', trackId: 'audio' } as const

  const envelope: AutomationEnvelope = {
    id: 'pan-lane',
    projectId: 'project',
    target,
    targetKey: automationTargetKey(target, 'pan'),
    parameterId: 'pan',
    enabled: true,
    points: [{ id: 'a', timeSec: 0, value: -1, interpolation: 'linear' }],
    updatedAt: 1,
  }

  expect(portableParameterTarget(envelope)).toEqual({ kind: 'parameter', scope: 'track', trackId: 'audio', effectInstanceId: undefined, parameterId: 'mixer.pan' })
})
