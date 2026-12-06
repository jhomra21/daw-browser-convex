import 'fake-indexeddb/auto'
import { createRoot, createSignal, flush } from 'solid-js'
import { afterEach, expect, test } from 'bun:test'

import { createLocalProject, LOCAL_CONTROL_PROJECT_METADATA_KEY, openLocalProjectDb, setLocalProjectTimeSignature } from '~/lib/local-project-db'
import { createLocalControlService } from '~/lib/local-control/local-control-service'
import { resetHermeticBrowserEnvironment } from '~/lib/test/hermetic-browser-environment'
import { useTimelinePreferences } from './useTimelinePreferences'

afterEach(resetHermeticBrowserEnvironment)

const actor = { subject: 'local:00000000-0000-4000-8000-000000000000' }

const until = async <Value>(read: () => Value, expected: Value) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    flush()

    if (JSON.stringify(read()) === JSON.stringify(expected)) return
    await Bun.sleep(5)
  }

  expect(read()).toEqual(expected)
}

const mount = (projectId: () => string, cloud?: { numerator: number; denominator: number }) => createRoot(() => useTimelinePreferences({
  projectId,
  cloudTimelineSettings: cloud && (() => ({
    tempoBpm: 120, loopEnabled: false, loopStartSec: 0, loopEndSec: 0,
    timeSignatureNumerator: cloud.numerator, timeSignatureDenominator: cloud.denominator,
  })),
}))

test('a local project whose metadata row is 7/8 reads 7/8', async () => {
  const project = await createLocalProject(`Signature ${crypto.randomUUID()}`)
  const db = await openLocalProjectDb(project.id)
  await db.put('projectState', {
    key: LOCAL_CONTROL_PROJECT_METADATA_KEY,
    value: { version: 1, name: project.name, updatedAt: 1, timeSignature: { numerator: 7, denominator: 8 } },
    updatedAt: 1,
  })

  const preferences = mount(() => project.id)
  await until(preferences.timeSignature, { numerator: 7, denominator: 8 })
})

test('a local control project.settings.set 3/4 is visible to the hook', async () => {
  const project = await createLocalProject(`Signature control ${crypto.randomUUID()}`)
  const preferences = mount(() => project.id)
  await until(preferences.timeSignature, { numerator: 4, denominator: 4 })

  const service = createLocalControlService({ actor })
  const snapshot = await service.snapshot({ projectId: project.id })

  await service.commit({
    version: 'v1',
    projectId: project.id,
    expectedRevision: snapshot.project.revision,
    idempotencyKey: 'signature-3-4',
    actions: [{ kind: 'project.settings.set', timeSignatureNumerator: 3, timeSignatureDenominator: 4 }],
  })

  await until(preferences.timeSignature, { numerator: 3, denominator: 4 })
})

test('a UI edit persists to the metadata row and the control snapshot sees it as a new revision', async () => {
  const project = await createLocalProject(`Signature edit ${crypto.randomUUID()}`)
  const service = createLocalControlService({ actor })
  const before = await service.snapshot({ projectId: project.id })
  const preferences = mount(() => project.id)
  await until(preferences.timeSignature, { numerator: 4, denominator: 4 })

  preferences.setTimeSignature({ numerator: 6, denominator: 8 })
  flush()
  expect(preferences.timeSignature()).toEqual({ numerator: 6, denominator: 8 })

  const after = await (async () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const current = await service.snapshot({ projectId: project.id })

      if (current.project.timeSignature.numerator === 6) return current
      await Bun.sleep(5)
    }

    throw new Error('The edit never reached the control snapshot.')
  })()

  expect(after.project.timeSignature).toEqual({ numerator: 6, denominator: 8 })
  expect(after.project.revision).toBe(before.project.revision + 1)
})

test('refuses a signature the metadata validator rejects', async () => {
  const project = await createLocalProject(`Signature invalid ${crypto.randomUUID()}`)
  await expect(setLocalProjectTimeSignature(project.id, { numerator: 0, denominator: 4 })).rejects.toThrow()
  await expect(setLocalProjectTimeSignature(project.id, { numerator: 4, denominator: 3 })).rejects.toThrow()
})

test('a cloud project reads the signature from its cloud settings and writes through the cloud callback', () => {
  const writes: unknown[] = []
  const [projectId] = createSignal('cloud-project')

  const preferences = createRoot(() => useTimelinePreferences({
    projectId,
    cloudTimelineSettings: () => ({
      tempoBpm: 120, loopEnabled: false, loopStartSec: 0, loopEndSec: 0,
      timeSignatureNumerator: 5, timeSignatureDenominator: 16,
    }),
    onCloudTimelineSettingsChange: (_id, settings) => writes.push(settings),
  }))

  expect(preferences.timeSignature()).toEqual({ numerator: 5, denominator: 16 })
  preferences.setTimeSignature({ numerator: 7, denominator: 8 })
  expect(writes).toEqual([{ timeSignatureNumerator: 7, timeSignatureDenominator: 8 }])
})

test('a cloud tempo accessor follows the latest subscription settings', () => {
  const [settings, setSettings] = createSignal({
    tempoBpm: 120, loopEnabled: false, loopStartSec: 0, loopEndSec: 0,
    timeSignatureNumerator: 4, timeSignatureDenominator: 4,
  })

  const preferences = createRoot(() => useTimelinePreferences({
    projectId: () => 'cloud-project',
    cloudTimelineSettings: settings,
  }))

  expect(preferences.bpm()).toBe(120)
  setSettings((current) => ({ ...current, tempoBpm: 90 }))
  flush()
  expect(preferences.bpm()).toBe(90)
})
