import { installPortableExportWorker } from '../../packages/audio-engine/src/portable-export-render-harness'
import type { PortableExportWorkerRequest, PortableExportWorkerResponse } from '@daw-browser/audio-engine/portable-export-worker-protocol'

type LockOptions = { mode?: 'shared' | 'exclusive' }

const publicDir = new URL('../../public/', import.meta.url)
const browserGlobals = ['Worker', 'AudioBuffer', 'fetch', 'navigator'] as const

/**
 * The browser's Worker, Web Locks and fetch, standing in with the shipped export Worker script and Wasm artifact.
 * Returns the function that restores the replaced globals.
 */
export const installPortableExportBrowserEnvironment = async () => {
  const originals = browserGlobals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  const harness = await installPortableExportWorker()

  // The export Worker script binds one message handler per process, so this shim serves the shipped script through the
  // shared harness. A real Worker dies with terminate(); the shared script must stay usable, so dispose is not forwarded.
  class ShippedWorker {
    onmessage: ((event: MessageEvent<PortableExportWorkerResponse>) => void) | null = null
    onerror: ((event: ErrorEvent) => void) | null = null

    constructor() {
      harness.listen((message) => this.onmessage?.(new MessageEvent('message', { data: message })))
    }

    postMessage(message: PortableExportWorkerRequest) {
      if (message.type !== 'dispose') harness.onmessage?.(new MessageEvent('message', { data: message }))
    }

    terminate() {}
  }

  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: ShippedWorker })
  Object.defineProperty(globalThis, 'AudioBuffer', {
    configurable: true,
    value: class {
      constructor(readonly options: { numberOfChannels: number; length: number; sampleRate: number }) {}
    },
  })
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    value: async (input: string | URL | Request) => {
      const path = new URL(String(input instanceof Request ? input.url : input), 'http://local/').pathname

      return new Response(await Bun.file(new URL(path.slice(1), publicDir)).arrayBuffer(), {
        headers: { 'content-type': path.endsWith('.json') ? 'application/json' : 'application/wasm' },
      })
    },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      ...globalThis.navigator,
      locks: {
        request: async <Value>(_name: string, _options: LockOptions, callback: (lock: { name: string }) => Promise<Value>) => callback({ name: 'export' }),
      },
    },
  })

  return () => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
}
