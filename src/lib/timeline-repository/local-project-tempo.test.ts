import 'fake-indexeddb/auto'
import { afterEach, describe, expect, spyOn, test, type Mock } from 'bun:test'
import { automationTargetKey, createAutomationTarget, projectLocatorSchema, type AutomationEnvelope } from '@daw-browser/shared'
import { loadLocalAutomationEnvelopes, setLocalAutomationEnvelope } from '~/lib/local-automation'
import { createLocalProject, createLocalProjectEntityRow, openLocalProjectDb } from '~/lib/local-project-db'
import { LOCATOR_ROW_KIND } from '~/lib/local-project-rows'
import { loadLocalProjectState, saveLocalProjectState } from '~/lib/local-project-state'
import { createLocalTimelineRepository } from './local-timeline-repository'

const loop = { enabled: true, startSec: 6, endSec: 12 }

// 120 BPM: 2 s is 4 beats, so every value below is a whole number of beats and 90 BPM lands on exact thirds.
const seed = async () => {
  const project = await createLocalProject(`Tempo ${crypto.randomUUID()}`)
  const projectId = project.id
  const repository = createLocalTimelineRepository(projectId)
  const instrument = await repository.createTrack({ id: 'instrument', kind: 'instrument' })
  const audio = await repository.createTrack({ id: 'audio', kind: 'audio' })

  await repository.createClip({
    id: 'midi', trackId: instrument.id, startSec: 3, duration: 2, leftPadSec: 0.5,
    midi: { wave: 'sine', notes: [{ beat: 0, length: 1, pitch: 60 }] },
  })

  await repository.createClip({
    id: 'warped', trackId: audio.id, startSec: 6, duration: 4, leftPadSec: 1, bufferOffsetSec: 1.5,
    sourceKind: 'upload', sampleUrl: 'https://example.test/warped.wav',
    audioWarp: { enabled: true, mode: 'stretch', sourceBpm: 100 },
  })

  await repository.createClip({
    id: 'unwarped', trackId: audio.id, startSec: 8, duration: 5, leftPadSec: 1, bufferOffsetSec: 2,
    sourceKind: 'upload', sampleUrl: 'https://example.test/unwarped.wav',
  })

  const target = createAutomationTarget({ kind: 'track', trackId: audio.id })

  const envelope: AutomationEnvelope = {
    id: 'automation', projectId, target, targetKey: automationTargetKey(target, 'volume'), parameterId: 'volume', enabled: true,
    points: [
      { id: 'p1', timeSec: 2, value: 0.5, interpolation: 'linear' },
      { id: 'p2', timeSec: 6, value: 1, interpolation: 'hold' },
    ],
    updatedAt: 1,
  }

  await setLocalAutomationEnvelope(projectId, envelope)
  const db = await openLocalProjectDb(projectId)
  await db.put('entities', createLocalProjectEntityRow(LOCATOR_ROW_KIND, 'verse', { id: 'verse', timeSec: 4, name: 'Verse' }, 1))
  await saveLocalProjectState(projectId, 'bpm', 120)
  await saveLocalProjectState(projectId, 'loop', loop)

  return { projectId, repository }
}

const readAll = async (projectId: string) => {
  const db = await openLocalProjectDb(projectId)

  return {
    entities: await db.getAll('entities'),
    bpm: await loadLocalProjectState<number>(projectId, 'bpm'),
    loop: await loadLocalProjectState<typeof loop>(projectId, 'loop'),
  }
}

const clipTiming = async (repository: ReturnType<typeof createLocalTimelineRepository>) => Object.fromEntries(
  (await repository.loadSnapshot()).clips.map(({ id, startSec, duration, leftPadSec, bufferOffsetSec }) => [id, { startSec, duration, leftPadSec, bufferOffsetSec }]),
)

let put: Mock<IDBObjectStore['put']> | undefined

afterEach(() => { put?.mockRestore() })

describe('setProjectTempo', () => {
  test('keeps every beat position in one write: MIDI, warped audio, unwarped start, automation, locators and the loop brace', async () => {
    const { projectId, repository } = await seed()

    const change = await repository.setProjectTempo(90)

    expect(change).toEqual({ fromBpm: 120, toBpm: 90 })
    const timing = await clipTiming(repository)
    expect(timing.midi?.startSec).toBeCloseTo(4, 9)
    expect(timing.midi?.duration).toBeCloseTo(8 / 3, 9)
    expect(timing.midi?.leftPadSec).toBe(0.5)
    expect(timing.warped?.startSec).toBeCloseTo(8, 9)
    expect(timing.warped?.duration).toBeCloseTo(16 / 3, 9)
    expect(timing.warped?.leftPadSec).toBeCloseTo(4 / 3, 9)
    expect(timing.warped?.bufferOffsetSec).toBe(1.5)
    expect(timing.unwarped).toEqual({ startSec: expect.closeTo(32 / 3, 9), duration: 5, leftPadSec: 1, bufferOffsetSec: 2 })

    const [automation] = await loadLocalAutomationEnvelopes(projectId)
    expect(automation?.points.map((point) => point.timeSec)).toEqual([expect.closeTo(8 / 3, 9), 8])

    const stored = await readAll(projectId)
    expect(stored.bpm).toBe(90)
    expect(stored.loop?.enabled).toBe(true)
    expect(stored.loop?.startSec).toBeCloseTo(8, 9)
    expect(stored.loop?.endSec).toBeCloseTo(16, 9)
    const locator = projectLocatorSchema.parse(stored.entities.find((row) => row.kind === LOCATOR_ROW_KIND)?.value)
    expect(locator).toMatchObject({ id: 'verse', name: 'Verse' })
    expect(locator.timeSec).toBeCloseTo(16 / 3, 9)
  })

  test('returns to the same seconds after the reverse change', async () => {
    const { projectId, repository } = await seed()
    const before = await readAll(projectId)
    const timingBefore = await clipTiming(repository)

    await repository.setProjectTempo(90)
    await repository.setProjectTempo(120)

    expect(await clipTiming(repository)).toEqual(timingBefore)
    const after = await readAll(projectId)
    expect(after.bpm).toBe(before.bpm)
    expect(after.loop).toEqual(before.loop)
    expect((await loadLocalAutomationEnvelopes(projectId))[0]?.points.map((point) => point.timeSec)).toEqual([2, 6])
    expect(after.entities.find((row) => row.kind === LOCATOR_ROW_KIND)?.value).toEqual({ id: 'verse', timeSec: 4, name: 'Verse' })
  })

  test('changes nothing when the tempo is already the project tempo', async () => {
    const { projectId, repository } = await seed()
    const before = await readAll(projectId)

    expect(await repository.setProjectTempo(120)).toBeUndefined()
    expect(await readAll(projectId)).toEqual(before)
  })

  test('leaves the bpm and every row as they were when a write fails part way', async () => {
    const { projectId, repository } = await seed()
    const before = await readAll(projectId)
    const realPut = IDBObjectStore.prototype.put

    // The loop row is the last write of the transaction: the bpm row and every clip, envelope and locator row went first.
    put = spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (value.key === 'loop') throw new Error('disk full')

      return realPut.call(this, value, key)
    })

    // Awaited directly: `expect(promise).rejects` made this test hang under Bun.
    const failure = await repository.setProjectTempo(90).then(() => undefined, (error) => error)
    put.mockRestore()

    expect(failure).toEqual(new Error('disk full'))

    expect(await readAll(projectId)).toEqual(before)
  })

  test('writes pending clip edits first so they are retimed too', async () => {
    const { repository } = await seed()

    await repository.moveClips([{ clipId: 'midi', trackId: 'instrument', startSec: 5 }])
    await repository.setProjectTempo(60)

    expect((await clipTiming(repository)).midi?.startSec).toBeCloseTo(10, 9)
  })
})
