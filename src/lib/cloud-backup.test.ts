import 'fake-indexeddb/auto'
import { expect, test } from 'bun:test'

import { createLocalAsset } from './local-assets'
import { createLocalProject } from './local-project-db'
import { runProjectBackup } from './cloud-backup'

const createRoot = () => {
  const files = new Map<string, File>()

  const assets = {
    getFileHandle: async (name: string) => ({
      createWritable: async () => {
        const chunks: Uint8Array[] = []

        return {
          write: async (chunk: Uint8Array) => { chunks.push(chunk) },
          close: async () => {
            const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
            let offset = 0

            for (const chunk of chunks) {
              bytes.set(chunk, offset)
              offset += chunk.byteLength
            }

            files.set(name, new File([bytes], name))
          },
          abort: async () => undefined,
        }
      },
      getFile: async () => files.get(name) ?? new File([], name),
    }),
    removeEntry: async (name: string) => { files.delete(name) },
  }

  const root = {
    getDirectoryHandle: async (name: string) => name === 'assets' ? assets : root,
    removeEntry: async () => undefined,
  }

  return root
}

test('backs up an imported asset that has never been uploaded', async () => {
  const storage = Object.getOwnPropertyDescriptor(navigator, 'storage')
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => createRoot() },
  })
  const originalFetch = globalThis.fetch
  let uploadedForm: FormData | undefined

  try {
    const project = await createLocalProject(`Cloud backup ${crypto.randomUUID()}`)

    const asset = await createLocalAsset({
      projectId: project.id,
      file: new File(['audio'], 'sample.wav', { type: 'audio/wav' }),
    })

    globalThis.fetch = Object.assign(async (_input: URL | RequestInfo, init?: RequestInit) => {
      if (init?.body instanceof FormData) uploadedForm = init.body

      return Response.json({
        ok: true,
        manifestVersion: 'manifest-version-1',
        uploadedAssetKeys: {
          [asset.id]: `projects/${project.id}/assets/${asset.id}/uploaded.wav`,
        },
      })
    }, { preconnect: originalFetch.preconnect })

    expect(await runProjectBackup(project.id)).toMatchObject({ ok: true })
    expect(uploadedForm?.get(`asset:${asset.id}`)).toBeInstanceOf(File)
  } finally {
    globalThis.fetch = originalFetch

    if (storage) Object.defineProperty(navigator, 'storage', storage)
    else Reflect.deleteProperty(navigator, 'storage')
  }
})
