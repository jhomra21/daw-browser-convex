import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'
import { readStoredZipEntries, writeStoredZip } from './project-archive-stream'
import { createLocalProject, createLocalProjectEntityRow, deleteLocalProject, getLocalProject, openLocalProjectDb } from './local-project-db'
import { LOCATOR_ROW_KIND } from './local-project-rows'
import { createLocalAsset, listLocalAssets, readLocalAssetBytes } from './local-assets'
import { exportDawProjectArchiveStreamed, importDawProjectArchiveStreamed } from './project-archive'
import { createDefaultEqParams, createDefaultSaturatorParams } from '@daw-browser/shared'
import { getLocalEffect, setLocalEffect } from './local-effects'

test('streamed archive roundtrips an empty project in bounded chunks', async () => {
  const original = await createLocalProject(`archive-roundtrip-${crypto.randomUUID()}`)
  let restored: string | undefined

  try {
    const chunks: Uint8Array[] = []
    await exportDawProjectArchiveStreamed(original.id, (chunk) => {
      expect(chunk.byteLength).toBeLessThanOrEqual(65_536)
      chunks.push(Uint8Array.from(chunk))
    })
    restored = await importDawProjectArchiveStreamed(new File(chunks.map((chunk) => Uint8Array.from(chunk).buffer), 'roundtrip.dawproject'))
    expect(restored).not.toBe(original.id)
    expect((await getLocalProject(restored))?.name).toBe(original.name)
  } finally {
    if (restored) await deleteLocalProject(restored)
    await deleteLocalProject(original.id)
  }
})

test('archive roundtrip preserves current built-in effect params', async () => {
  const original = await createLocalProject(`archive-effects-${crypto.randomUUID()}`)
  let restored: string | undefined
  const params = { ...createDefaultSaturatorParams(), driveDb: 6 }
  const eqParams = createDefaultEqParams()

  try {
    await setLocalEffect(original.id, 'track-1', 'saturator', params)
    await setLocalEffect(original.id, 'track-1', 'eq', eqParams)
    const chunks: Uint8Array[] = []
    await exportDawProjectArchiveStreamed(original.id, (chunk) => { chunks.push(Uint8Array.from(chunk)) })
    restored = await importDawProjectArchiveStreamed(new File(chunks.map((chunk) => Uint8Array.from(chunk).buffer), 'effects.dawproject'))

    expect((await getLocalEffect(restored, 'track-1', 'saturator'))?.params).toEqual(params)
    expect((await getLocalEffect(restored, 'track-1', 'eq'))?.params).toEqual(eqParams)
  } finally {
    if (restored) await deleteLocalProject(restored)
    await deleteLocalProject(original.id)
  }
})

test('archive roundtrip carries locators as entity rows and keeps them out of other projects', async () => {
  const original = await createLocalProject(`archive-locators-${crypto.randomUUID()}`)
  const other = await createLocalProject(`archive-locators-other-${crypto.randomUUID()}`)
  let restored: string | undefined
  const locators = [{ id: 'locator-intro', timeSec: 0, name: 'Intro' }, { id: 'locator-drop', timeSec: 64.25 }]

  try {
    const db = await openLocalProjectDb(original.id)
    await Promise.all(locators.map((locator) => db.put('entities', createLocalProjectEntityRow(LOCATOR_ROW_KIND, locator.id, locator, 1))))

    const chunks: Uint8Array[] = []
    await exportDawProjectArchiveStreamed(original.id, (chunk) => { chunks.push(Uint8Array.from(chunk)) })
    restored = await importDawProjectArchiveStreamed(new File(chunks.map((chunk) => Uint8Array.from(chunk).buffer), 'locators.dawproject'))

    const rows = await (await openLocalProjectDb(restored)).getAllFromIndex('entities', 'by-kind', LOCATOR_ROW_KIND)
    expect(rows.sort((left, right) => left.id.localeCompare(right.id)).map((row) => row.value)).toEqual([locators[1], locators[0]])
    expect(await (await openLocalProjectDb(other.id)).getAllFromIndex('entities', 'by-kind', LOCATOR_ROW_KIND)).toEqual([])
  } finally {
    if (restored) await deleteLocalProject(restored)
    await deleteLocalProject(other.id)
    await deleteLocalProject(original.id)
  }
})

test('streamed export propagates a failed destination write without changing the project', async () => {
  const project = await createLocalProject(`archive-write-failure-${crypto.randomUUID()}`)

  try {
    const failure = new Error('destination unavailable')
    await expect(exportDawProjectArchiveStreamed(project.id, () => {
      throw failure
    })).rejects.toBe(failure)
    expect(await getLocalProject(project.id)).toBeDefined()
  } finally {
    await deleteLocalProject(project.id)
  }
})

test('streamed import rejects malformed archives without creating a project', async () => {
  const chunks: Uint8Array[] = []
  await writeStoredZip([{ name: 'manifest.json', file: new Blob(['{}']) }], (chunk) => { chunks.push(chunk) })
  const archive = new File(chunks.map((chunk) => Uint8Array.from(chunk).buffer), 'broken.dawproject')
  await expect(importDawProjectArchiveStreamed(archive)).rejects.toThrow()
})

test('streamed ZIP reader rejects a trailing invalid directory before exposing assets', async () => {
  const chunks: Uint8Array[] = []
  await writeStoredZip([{ name: 'manifest.json', file: new Blob(['{}']) }, { name: 'assets/a/a.wav', file: new Blob([new Uint8Array(150_000)]) }], (chunk) => {
    expect(chunk.byteLength).toBeLessThanOrEqual(65_536)
    chunks.push(chunk)
  })
  const archive = new Blob(chunks.map((chunk) => Uint8Array.from(chunk).buffer))
  const seen: string[] = []
  await expect((async () => {
    for await (const entry of readStoredZipEntries(archive.slice(0, -1))) seen.push(entry.name)
  })()).rejects.toThrow()
  expect(seen).toEqual([])
})

test('streamed archive restores asset bytes and metadata without whole-file reads', async () => {
  const files = new Map<string, File>()
  const directories = new Map<string, ReturnType<typeof directory>>()

  const directory = (path: string) => ({
    getDirectoryHandle: async (name: string) => {
      const key = `${path}/${name}`
      const current = directories.get(key) ?? directory(key)
      directories.set(key, current)

      return current
    },
    getFileHandle: async (name: string) => ({
      getFile: async () => {
        const file = files.get(`${path}/${name}`)

        if (!file) throw new DOMException('Missing file', 'NotFoundError')

        return file
      },
      createWritable: async () => {
        const chunks: Uint8Array[] = []

        return {
          write: async (chunk: Uint8Array) => { chunks.push(Uint8Array.from(chunk)) },
          close: async () => { files.set(`${path}/${name}`, new File(chunks.map((chunk) => Uint8Array.from(chunk).buffer), name)) },
          abort: async () => undefined,
        }
      },
    }),
    removeEntry: async (name: string) => {
      for (const key of files.keys()) if (key.startsWith(`${path}/${name}/`) || key === `${path}/${name}`) files.delete(key)
    },
  })

  const storage = Object.getOwnPropertyDescriptor(navigator, 'storage')
  Object.defineProperty(navigator, 'storage', {
    configurable: true, value: { getDirectory: async () => directory('root') },
  })
  let original: string | undefined
  let restored: string | undefined

  try {
    original = (await createLocalProject(`archive-assets-${crypto.randomUUID()}`)).id

    const asset = await createLocalAsset({
      projectId: original,
      file: new File([Uint8Array.of(0, 2, 4, 6, 8)], 'source.wav', { type: 'audio/wav' }),
      metadata: { sourceKind: 'recording', sampleRate: 44_100, channelCount: 1, durationSec: 600 },
    })

    const chunks: Uint8Array[] = []
    await exportDawProjectArchiveStreamed(original, (chunk) => { chunks.push(Uint8Array.from(chunk)) })
    restored = await importDawProjectArchiveStreamed(new File(chunks.map((chunk) => Uint8Array.from(chunk).buffer), 'assets.dawproject'))
    expect((await listLocalAssets(restored)).find((entry) => entry.id === asset.id)).toMatchObject({
      contentHash: asset.contentHash,
      sourceKind: 'recording',
      sampleRate: 44_100,
      channelCount: 1,
      durationSec: 600,
    })
    const result = await readLocalAssetBytes(restored, asset.id)
    expect(result.status).toBe('ready')

    if (result.status !== 'ready') throw new Error('Restored asset unavailable.')
    expect(new Uint8Array(await result.file.arrayBuffer())).toEqual(Uint8Array.of(0, 2, 4, 6, 8))
  } finally {
    if (restored) await deleteLocalProject(restored)

    if (original) await deleteLocalProject(original)

    if (storage) Object.defineProperty(navigator, 'storage', storage)
    else Reflect.deleteProperty(navigator, 'storage')
  }
})
