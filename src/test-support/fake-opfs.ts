import type { StreamTargetChunk } from 'mediabunny'

type Chunk = Uint8Array | StreamTargetChunk

// A growable byte store with positional writes: what FileSystemWritableFileStream does for a random-access encoder.
class FakeWritable extends WritableStream<Chunk> {
  constructor(commit: (bytes: Uint8Array) => void, fail: (() => Error | undefined) | undefined) {
    let bytes = new Uint8Array(0)
    let cursor = 0

    const apply = (chunk: Chunk) => {
      const failure = fail?.()

      if (failure) throw failure
      const data = chunk instanceof Uint8Array ? chunk : chunk.data
      const position = chunk instanceof Uint8Array ? cursor : chunk.position

      if (position + data.byteLength > bytes.byteLength) {
        const grown = new Uint8Array(Math.max(bytes.byteLength * 2, position + data.byteLength))
        grown.set(bytes)
        bytes = grown
      }

      bytes.set(data, position)
      cursor = position + data.byteLength
    }

    let high = 0
    const track = (chunk: Chunk) => {
      apply(chunk)
      high = Math.max(high, cursor)
    }

    super({ write: track, close: () => commit(bytes.slice(0, high)) })
    this.write = async (chunk) => { track(chunk) }
    this.finish = async () => { commit(bytes.slice(0, high)) }
  }

  write: (chunk: Chunk) => Promise<void>
  finish: () => Promise<void>
}

class FakeFileHandle {
  readonly kind = 'file'
  constructor(readonly name: string, private readonly files: Map<string, Uint8Array>, private readonly fail: (() => Error | undefined) | undefined) {}

  async createWritable() {
    const writable = new FakeWritable((bytes) => { this.files.set(this.name, bytes) }, this.fail)

    // The method API of the real stream: close() commits, abort() drops.
    return Object.assign(writable, { close: writable.finish, abort: async () => undefined })
  }

  async getFile() {
    const bytes = this.files.get(this.name)

    if (!bytes) throw new DOMException('Not found', 'NotFoundError')

    return new File([bytes.slice()], this.name)
  }
}

class FakeDirectory {
  readonly kind = 'directory'
  readonly files = new Map<string, Uint8Array>()
  readonly directories = new Map<string, FakeDirectory>()

  constructor(private readonly fail: (() => Error | undefined) | undefined) {}

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const existing = this.directories.get(name)

    if (existing) return existing

    if (!options?.create) throw new DOMException('Not found', 'NotFoundError')
    const created = new FakeDirectory(this.fail)
    this.directories.set(name, created)

    return created
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException('Not found', 'NotFoundError')
      this.files.set(name, new Uint8Array(0))
    }

    return new FakeFileHandle(name, this.files, this.fail)
  }

  async removeEntry(name: string) {
    if (!this.files.delete(name) && !this.directories.delete(name)) throw new DOMException('Not found', 'NotFoundError')
  }
}

/**
 * An in-memory origin private file system standing in for navigator.storage.getDirectory().
 * `failWrites` makes every write throw the returned error, which is how a full disk looks to the code under test.
 */
export const installFakeOpfs = (options: { failWrites?: () => Error | undefined } = {}) => {
  const root = new FakeDirectory(options.failWrites)
  const original = Object.getOwnPropertyDescriptor(navigator, 'storage')
  Object.defineProperty(navigator, 'storage', { configurable: true, value: { getDirectory: async () => root } })

  return {
    root,
    restore: () => {
      if (original) Object.defineProperty(navigator, 'storage', original)
      else Reflect.deleteProperty(navigator, 'storage')
    },
  }
}

/** Every file under the root, as `dir/dir/name`, so a test can assert that a spool or an asset is gone. */
export const listFakeOpfsFiles = (directory: FakeDirectory, prefix = ''): string[] => [
  ...[...directory.files.keys()].map((name) => `${prefix}${name}`),
  ...[...directory.directories].flatMap(([name, child]) => listFakeOpfsFiles(child, `${prefix}${name}/`)),
]
