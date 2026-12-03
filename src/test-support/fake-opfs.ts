import type { StreamTargetChunk } from 'mediabunny'

type Chunk = Uint8Array | StreamTargetChunk

// Returns the error a write to this file path fails with, or nothing to let it through.
type FailWrites = (path: string) => Error | undefined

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
  constructor(readonly name: string, private readonly files: Map<string, Uint8Array>, private readonly fail: FailWrites | undefined, private readonly directoryPath: string) {}

  async createWritable() {
    const writable = new FakeWritable((bytes) => { this.files.set(this.name, bytes) }, this.fail && (() => this.fail?.(`${this.directoryPath}${this.name}`)))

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

  constructor(private readonly fail: FailWrites | undefined, private readonly path = '') {}

  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    const existing = this.directories.get(name)

    if (existing) return existing

    if (!options?.create) throw new DOMException('Not found', 'NotFoundError')
    const created = new FakeDirectory(this.fail, `${this.path}${name}/`)
    this.directories.set(name, created)

    return created
  }

  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException('Not found', 'NotFoundError')
      this.files.set(name, new Uint8Array(0))
    }

    return new FakeFileHandle(name, this.files, this.fail, this.path)
  }

  async *entries() {
    for (const name of this.files.keys()) yield [name, new FakeFileHandle(name, this.files, this.fail, this.path)] as const

    for (const [name, directory] of this.directories) yield [name, directory] as const
  }

  // The path from this directory to a descendant, as FileSystemDirectoryHandle.resolve returns it; null when it is not below.
  async resolve(descendant: FakeDirectory): Promise<string[] | null> {
    if (descendant === this) return []

    for (const [name, child] of this.directories) {
      const path = await child.resolve(descendant)

      if (path) return [name, ...path]
    }

    return null
  }

  async removeEntry(name: string, _options?: { recursive?: boolean }) {
    if (!this.files.delete(name) && !this.directories.delete(name)) throw new DOMException('Not found', 'NotFoundError')
  }
}

/**
 * An in-memory origin private file system standing in for navigator.storage.getDirectory().
 * `failWrites` makes a write throw the error it returns for the file's path, which is how a full disk looks to the code under test.
 */
export const installFakeOpfs = (options: { failWrites?: FailWrites } = {}) => {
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
