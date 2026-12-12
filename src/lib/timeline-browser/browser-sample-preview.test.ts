import { afterEach, describe, expect, spyOn, test } from "bun:test"
import type { SampleDragReference } from "~/lib/sample-drag-data"
import { createBrowserSamplePreview, createEngineSamplePreview } from "./browser-sample-preview"

class FakeNode {
  readonly numberOfInputs = 1
  disconnects = 0
  connectedTo: FakeNode | undefined
  connect(destination: FakeNode) { this.connectedTo = destination }
  disconnect() { this.disconnects += 1 }
}

class FakeSource extends FakeNode {
  buffer: { readonly duration: number } | null = null
  starts: unknown[][] = []
  stops = 0
  private endedListeners: Array<() => void> = []
  start(...args: unknown[]) { this.starts.push(args) }
  stop() { this.stops += 1 }
  addEventListener(_type: "ended", listener: () => void) { this.endedListeners.push(listener) }
  fireEnded() { for (const listener of this.endedListeners) listener() }
}

class FakeGain extends FakeNode {
  gain = { value: 1 }
}

const createFakeContext = () => {
  const sources: FakeSource[] = []
  const gains: FakeGain[] = []
  const destination = new FakeNode()

  return {
    sources,
    gains,
    destination,
    createBufferSource: () => { const source = new FakeSource(); sources.push(source);

 return source },
    createGain: () => { const gain = new FakeGain(); gains.push(gain);

 return gain },
  }
}

const sample = (name: string): SampleDragReference => ({ url: `https://samples.test/${name}.wav`, name, assetKey: `asset:${name}`, sourceKind: "upload" })
const buffer = { duration: 2 }
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

const setup = (options: {
  enabled?: boolean
  contextGate?: Promise<void>
  load?: (sample: SampleDragReference, signal: AbortSignal) => Promise<{ readonly duration: number } | null>
} = {}) => {
  const context = createFakeContext()
  const loaded: string[] = []
  let enabled = options.enabled ?? true

  const preview = createBrowserSamplePreview({
    enabled: () => enabled,
    context: async () => {
      await options.contextGate

      return context
    },
    load: options.load ?? (async (target) => { loaded.push(target.assetKey);

 return buffer }),
  })

  return { context, loaded, preview, setEnabled: (next: boolean) => { enabled = next } }
}

describe("browser sample preview", () => {
  afterEach(() => { spyOn(console, "warn").mockRestore() })

  test("plays the sample once from its start through a preview gain into the context destination", async () => {
    const { context, preview } = setup()
    await preview.select("kick", sample("kick"))

    expect(context.sources).toHaveLength(1)
    const [source] = context.sources
    const [gain] = context.gains
    expect(source?.buffer).toBe(buffer)
    expect(source?.starts).toEqual([[]])
    expect(source?.connectedTo).toBe(gain)
    expect(gain?.connectedTo).toBe(context.destination)
  })

  test("selecting another sample stops the previous one and plays the new one", async () => {
    const { context, preview } = setup()
    await preview.select("kick", sample("kick"))
    await preview.select("snare", sample("snare"))

    expect(context.sources.map((source) => [source.starts.length, source.stops])).toEqual([[1, 1], [1, 0]])
    expect(context.sources[0]?.disconnects).toBe(1)
  })

  test("selecting the playing sample again stops it", async () => {
    const { context, preview } = setup()
    await preview.select("kick", sample("kick"))
    await preview.select("kick", sample("kick"))

    expect(context.sources).toHaveLength(1)
    expect(context.sources[0]?.stops).toBe(1)
  })

  test("stop silences the sample, and a late ended event is harmless", async () => {
    const { context, preview } = setup()
    await preview.select("kick", sample("kick"))
    preview.stop()
    preview.stop()
    context.sources[0]?.fireEnded()

    expect(context.sources[0]?.stops).toBe(1)
    expect(context.sources[0]?.disconnects).toBeGreaterThan(0)
  })

  test("a sample that plays to its end disconnects its nodes and can be previewed again", async () => {
    const { context, preview } = setup()
    await preview.select("kick", sample("kick"))
    context.sources[0]?.fireEnded()

    expect(context.sources[0]?.disconnects).toBe(1)
    expect(context.gains[0]?.disconnects).toBe(1)
    expect(context.sources[0]?.stops).toBe(0)

    await preview.select("kick", sample("kick"))
    expect(context.sources).toHaveLength(2)
    expect(context.sources[1]?.starts).toHaveLength(1)
  })

  test("does nothing while Preview is off, unless the preview is forced", async () => {
    const { context, loaded, preview } = setup({ enabled: false })
    await preview.select("kick", sample("kick"))

    expect(loaded).toEqual([])
    expect(context.sources).toHaveLength(0)

    await preview.select("kick", sample("kick"), true)
    expect(context.sources).toHaveLength(1)
  })

  test("a selection replaced while still loading never plays", async () => {
    const releases = new Map<string, () => void>()

    const { context, preview } = setup({
      load: (target) => new Promise((resolve) => { releases.set(target.assetKey, () => resolve(buffer)) }),
    })

    const first = preview.select("kick", sample("kick"))
    const second = preview.select("snare", sample("snare"))
    await settle()
    releases.get("asset:snare")?.()
    await second
    releases.get("asset:kick")?.()
    await first

    expect(context.sources).toHaveLength(1)
    expect(context.sources[0]?.buffer).toBe(buffer)
    expect(context.sources[0]?.stops).toBe(0)
  })

  test("stop cancels a sample that is still loading", async () => {
    let release = () => {}
    const { context, preview } = setup({ load: () => new Promise((resolve) => { release = () => resolve(buffer) }) })
    const pending = preview.select("kick", sample("kick"))
    await settle()
    preview.stop()
    release()
    await pending

    expect(context.sources).toHaveLength(0)
  })

  test("a sample that cannot load is silent: no source, no throw, one console warning at most", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {})
    const missing = setup({ load: async () => null })
    await missing.preview.select("kick", sample("kick"))
    expect(missing.context.sources).toHaveLength(0)

    const failing = setup({ load: async () => { throw new Error("HTTP 404") } })
    await failing.preview.select("kick", sample("kick"))
    expect(failing.context.sources).toHaveLength(0)
    expect(warn.mock.calls.length).toBeLessThanOrEqual(2)

    await failing.preview.select("kick", sample("kick"))
    expect(failing.context.sources).toHaveLength(0)
  })

  test("an unavailable audio context is silent", async () => {
    const preview = createBrowserSamplePreview({ enabled: () => true, context: async () => undefined, load: async () => buffer })
    await preview.select("kick", sample("kick"))
  })
  test("a replaced or stopped selection aborts its load, so one load is in flight at a time", async () => {
    const signals: AbortSignal[] = []
    const warn = spyOn(console, "warn").mockImplementation(() => {})

    const { preview } = setup({
      load: (_target, signal) => {
        signals.push(signal)

        return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
      },
    })

    const first = preview.select("kick", sample("kick"))
    await settle()
    const second = preview.select("snare", sample("snare"))
    await settle()
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])

    preview.stop()
    await Promise.all([first, second])
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
    expect(warn).not.toHaveBeenCalled()
  })

  test("selections replaced before the context is ready never start a load", async () => {
    let open = () => {}
    const contextGate = new Promise<void>((resolve) => { open = resolve })
    const { loaded, preview } = setup({ contextGate })
    const pending = [preview.select("a", sample("a")), preview.select("b", sample("b")), preview.select("c", sample("c"))]
    open()
    await Promise.all(pending)
    expect(loaded).toEqual(["asset:c"])

    const stopped = setup({ contextGate })
    const cancelled = [stopped.preview.select("a", sample("a")), stopped.preview.select("b", sample("b")), stopped.preview.select("c", sample("c"))]
    stopped.preview.stop()
    await Promise.all(cancelled)
    expect(stopped.loaded).toEqual([])
  })

  test("with Preview off a new selection stops a forced preview", async () => {
    const { context, loaded, preview } = setup({ enabled: false })
    await preview.select("kick", sample("kick"), true)
    await preview.select("snare", sample("snare"))

    expect(loaded).toEqual(["asset:kick"])
    expect(context.sources).toHaveLength(1)
    expect(context.sources[0]?.stops).toBe(1)
  })

  test("a forced selection of the playing sample restarts it instead of stopping it", async () => {
    const { context, preview } = setup({ enabled: false })
    await preview.select("kick", sample("kick"), true)
    await preview.select("kick", sample("kick"), true)

    expect(context.sources.map((source) => [source.starts.length, source.stops])).toEqual([[1, 1], [1, 0]])
  })
})

describe("engine sample preview", () => {
  // Other suites in the same bun process leave `fetch` as an accessor, which spyOn refuses; swap the property directly.
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch")

  afterEach(() => {
    if (fetchDescriptor) Object.defineProperty(globalThis, "fetch", fetchDescriptor)
  })

  test("a superseded selection is never fetched before the context is ready, nor decoded after", async () => {
    let decodes = 0
    let openContext = () => {}
    const contextGate = new Promise<void>((resolve) => { openContext = resolve })
    const fetches = new Map<string, () => void>()

    const pendingFetch = (input: RequestInfo | URL) => new Promise<Response>((resolve) => {
      fetches.set(String(input), () => resolve(new Response(new Uint8Array([1]))))
    })

    Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: Object.assign(pendingFetch, { preconnect: () => {} }) })

    const preview = createEngineSamplePreview({
      audioEngine: {
        ensureAudio: () => {},
        resume: async () => { await contextGate },
        getAudioContext: () => createFakeContext(),
        decodeAudioData: () => {
          decodes += 1

          return new Promise(() => {})
        },
      },
      projectId: () => "project",
      enabled: () => true,
    })

    void preview.select("a", sample("a"))
    void preview.select("b", sample("b"))
    void preview.select("c", sample("c"))
    openContext()
    await settle()
    expect([...fetches.keys()]).toEqual([sample("c").url])

    void preview.select("d", sample("d"))
    await settle()

    for (const release of fetches.values()) release()
    await settle()

    expect(decodes).toBe(1)
    preview.stop()
  })
})
