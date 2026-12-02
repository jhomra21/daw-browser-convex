import { expect, spyOn, test } from 'bun:test'
import type { ProjectMidiMapping } from '@daw-browser/shared'
import type { LiveProcessorControl, LiveProcessorControlRequest, LiveProcessorControlResult } from '~/lib/live-processor-control'
import type { MidiInputEvent } from '~/lib/midi/midi-input'
import { createProjectMidiMappingRouter } from './project-midi-mapping-router'

const settle = async () => { for (let turn = 0; turn < 20; turn++) await Bun.sleep(0) }

const cc = (value: number): MidiInputEvent => ({ sourceId: 'in', timeStamp: 0, channel: 1, kind: 'control-change', controller: 7, value })

const fader = (id: string): ProjectMidiMapping => (
  { id, source: { kind: 'cc', controller: 7 }, target: { trackId: `track-${id}`, parameterId: 'volume' }, outputMin: 0, outputMax: 1 }
)

const scriptedControl = (results: (request: LiveProcessorControlRequest, attempt: number) => LiveProcessorControlResult) => {
  const requests: LiveProcessorControlRequest[] = []
  const control: Pick<LiveProcessorControl, 'preview'> = { preview: async (request) => results(request, requests.push(request)) }

  return { control, requests }
}

const accepted = (): LiveProcessorControlResult => ({ accepted: true, sequence: 1 })

test('a value queued before the mappings changed is never sent', async () => {
  const { control, requests } = scriptedControl(accepted)
  const router = createProjectMidiMappingRouter({ control: () => control })
  router.setMappings([fader('a')])

  router.receive(cc(0.5))
  router.setMappings([])
  await settle()

  expect(requests).toEqual([])
})

test('a value queued for one mapping set is dropped when another set replaces it', async () => {
  const { control, requests } = scriptedControl(accepted)
  const router = createProjectMidiMappingRouter({ control: () => control })
  router.setMappings([fader('a')])

  router.receive(cc(0.5))
  router.setMappings([fader('b')])
  await settle()
  router.receive(cc(1))
  await settle()

  expect(requests.map((request) => request.instanceId)).toEqual(['mixer:track-b'])
})

test('a stale delivery is retried once with the newest value, and a newer move replaces the retry', async () => {
  const { control, requests } = scriptedControl((_request, attempt) => attempt === 1 ? { accepted: false, reason: 'stale' } : accepted())
  const router = createProjectMidiMappingRouter({ control: () => control })
  router.setMappings([fader('a')])

  router.receive(cc(0.5))
  await settle()

  expect(requests.map((request) => request.values[0]?.value)).toEqual([0.5, 0.5])
})

test('a refused delivery that keeps failing is reported once instead of vanishing', async () => {
  const { control, requests } = scriptedControl(() => ({ accepted: false, reason: 'bridge-error', error: 'worker gone' }))
  const router = createProjectMidiMappingRouter({ control: () => control })
  const report = spyOn(console, 'error').mockImplementation(() => undefined)
  router.setMappings([fader('a')])

  router.receive(cc(0.5))
  await settle()

  expect(requests).toHaveLength(2)
  expect(report).toHaveBeenCalledTimes(1)
  expect(String(report.mock.calls[0]?.[0])).toContain('bridge-error')
  report.mockRestore()
})

test('a delivery nothing is owed for is dropped without a retry or a report', async () => {
  const { control, requests } = scriptedControl(() => ({ accepted: false, reason: 'cancelled' }))
  const router = createProjectMidiMappingRouter({ control: () => control })
  const report = spyOn(console, 'error').mockImplementation(() => undefined)
  router.setMappings([fader('a')])

  router.receive(cc(0.5))
  await settle()

  expect(requests).toHaveLength(1)
  expect(report).not.toHaveBeenCalled()
  report.mockRestore()
})
