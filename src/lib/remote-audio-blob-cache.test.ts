import { expect, test } from 'bun:test'

import { createRemoteAudioBlobCache } from './remote-audio-blob-cache'

const blob = (content: string) => new Blob([content])

const deferred = <Value>() => {
  let resolve: (value: Value) => void = () => {}
  const promise = new Promise<Value>((nextResolve) => { resolve = nextResolve })

  return { promise, resolve }
}

test('evicts the least recently used finished blobs to stay within the byte cap', async () => {
  const fetched: string[] = []

  const cache = createRemoteAudioBlobCache(2, async (input) => {
    const url = String(input)
    fetched.push(url)

    return new Response(blob(url.slice(-1)))
  })

  await cache.read('https://samples.example/a')
  await cache.read('https://samples.example/b')
  await cache.read('https://samples.example/a')
  await cache.read('https://samples.example/c')
  await cache.read('https://samples.example/b')

  expect(fetched).toEqual([
    'https://samples.example/a',
    'https://samples.example/b',
    'https://samples.example/c',
    'https://samples.example/b',
  ])
})

test('uses but does not retain a single blob larger than the byte cap', async () => {
  let fetches = 0

  const cache = createRemoteAudioBlobCache(2, async () => {
    fetches += 1

    return new Response(blob('large'))
  })

  expect(await cache.read('https://samples.example/large')).toEqual(blob('large'))
  expect(await cache.read('https://samples.example/large')).toEqual(blob('large'))
  expect(fetches).toBe(2)
})

test('does not evict an in-flight request when completed blobs exceed the cap', async () => {
  const pending = deferred<Response>()
  let fetches = 0

  const cache = createRemoteAudioBlobCache(1, async (input) => {
    fetches += 1

    return String(input).endsWith('in-flight')
      ? pending.promise
      : new Response(blob('xx'))
  })

  const first = cache.read('https://samples.example/in-flight')
  await cache.read('https://samples.example/completed')
  const second = cache.read('https://samples.example/in-flight')
  pending.resolve(new Response(blob('x')))

  expect(await first).toEqual(blob('x'))
  expect(await second).toEqual(blob('x'))
  expect(fetches).toBe(2)
})

test('drops failed requests so a later call retries', async () => {
  let fetches = 0

  const cache = createRemoteAudioBlobCache(5, async () => {
    fetches += 1

    return fetches === 1
      ? new Response(null, { status: 503 })
      : new Response(blob('ok'))
  })

  await expect(cache.read('https://samples.example/retry')).rejects.toThrow('HTTP 503')
  expect(await cache.read('https://samples.example/retry')).toEqual(blob('ok'))
  expect(fetches).toBe(2)
})

test('clears finished blobs when the owning project changes', async () => {
  let fetches = 0

  const cache = createRemoteAudioBlobCache(5, async () => {
    fetches += 1

    return new Response(blob('x'))
  })

  await cache.read('https://samples.example/project')
  cache.clear()
  await cache.read('https://samples.example/project')

  expect(fetches).toBe(2)
})
