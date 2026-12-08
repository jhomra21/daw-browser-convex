// A local import stores its asset beside the open project. Failure caught: the Assets list of a local project showed only what
// was stored when it opened, so imported files appeared after a reload.
import '~/test-support/offline-convex-client'
import '~/test-support/query-client-browser-mode'
import 'fake-indexeddb/auto'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createComponent } from 'solid-js'
import { QueryClient, QueryClientProvider } from '@tanstack/solid-query'
import { createLocalAsset } from '~/lib/local-assets'
import { createLocalProject } from '~/lib/local-project-db'
import { createFlushedRoot, flushChain, mountElement } from '~/test-support/create-flushed-root'
import { installFakeOpfs } from '~/test-support/fake-opfs'
import { useProjectSamples } from './useProjectSamples'

let fakeOpfs: ReturnType<typeof installFakeOpfs>

beforeAll(() => { fakeOpfs = installFakeOpfs() })

afterAll(() => fakeOpfs.restore())

const importFile = (projectId: string, name: string) => createLocalAsset({
  projectId,
  file: new File([new Uint8Array(8)], name, { type: 'audio/wav' }),
  metadata: { durationSec: 1, sampleRate: 44100, channelCount: 1, sourceKind: 'upload' },
})

test('a file imported into a local project appears in its sample list without a reload', async () => {
  const project = await createLocalProject(`Samples ${crypto.randomUUID()}`)
  await importFile(project.id, 'first.wav')

  const names = createFlushedRoot(() => {
    let samples: () => string[] = () => []

    mountElement(() => createComponent(QueryClientProvider, {
      client: new QueryClient(),
      get children() {
        const hook = useProjectSamples({ projectId: () => project.id, userId: () => 'user', enabled: () => true, includeUsage: () => false })
        samples = () => hook.samples().map((sample) => sample.name).sort()

        return undefined
      },
    }))

    return () => samples()
  })

  const until = async (expected: string[]) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      flushChain()

      if (JSON.stringify(names()) === JSON.stringify(expected)) return
      await Bun.sleep(5)
    }

    expect(names()).toEqual(expected)
  }

  await until(['first.wav'])
  await importFile(project.id, 'second.wav')
  await until(['first.wav', 'second.wav'])
}, 30_000)
