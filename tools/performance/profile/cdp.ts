// Minimal CDP client over Bun's WebSocket for attribution runs (heap snapshots, CPU profiles, traces).
import type { z } from "zod"

export type Cdp = {
  send: (method: string, params?: z.core.util.JSONType) => Promise<any>
  on: (method: string, handler: (params: any) => void) => void
  close: () => void
}

export const connectCdp = async (wsUrl: string): Promise<Cdp> => {
  const socket = new WebSocket(wsUrl)
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true })
    socket.addEventListener("error", () => reject(new Error("CDP connect failed")), { once: true })
  })

  let nextId = 0
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
  const handlers = new Map<string, ((params: any) => void)[]>()

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data))

    if (message.id !== undefined) {
      const entry = pending.get(message.id)
      pending.delete(message.id)

      if (message.error) entry?.reject(new Error(message.error.message))
      else entry?.resolve(message.result)
    } else {
      for (const handler of handlers.get(message.method) ?? []) handler(message.params)
    }
  })

  return {
    send: (method, params) => new Promise((resolve, reject) => {
      const id = ++nextId
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    }),
    on: (method, handler) => { handlers.set(method, [...(handlers.get(method) ?? []), handler]) },
    close: () => socket.close(),
  }
}

export const pageSocketUrl = async (port: number, urlPrefix: string) => {
  const targets: { type: string; url: string; webSocketDebuggerUrl: string }[] = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const page = targets.find((target) => target.type === "page" && target.url.startsWith(urlPrefix))

  if (!page) throw new Error(`No page target for ${urlPrefix}: ${targets.map((target) => target.url).join(", ")}`)

  return page.webSocketDebuggerUrl
}

export const evaluate = async (cdp: Cdp, expression: string) => {
  const result = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })

  if (result.exceptionDetails) throw new Error(`evaluate failed: ${expression.slice(0, 120)} ${JSON.stringify(result.exceptionDetails).slice(0, 300)}`)

  return result.result.value
}

export const heapSnapshotToFile = async (cdp: Cdp, file: string) => {
  const writer = Bun.file(file).writer()
  const handler = (params: { chunk: string }) => { writer.write(params.chunk) }

  cdp.on("HeapProfiler.addHeapSnapshotChunk", handler)
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false, captureNumericValue: false })
  await writer.end()
}

// DOM churn: which elements get attribute/text/child mutations over a window (drives style recalculation).
export const observeMutations = (cdp: Cdp, seconds: number) => evaluate(cdp, `new Promise((resolve) => {
  const counts = new Map(); let total = 0
  const describe = (node) => { const el = node.nodeType === 1 ? node : node.parentElement; if (!el) return "?"; return el.tagName.toLowerCase() + "|" + (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("data-testid") || String(el.getAttribute("class") || "").slice(0, 48)) }
  const observer = new MutationObserver((records) => { for (const record of records) { total += 1; const key = record.type + ":" + (record.attributeName ?? "") + " " + describe(record.target); counts.set(key, (counts.get(key) ?? 0) + 1) } })
  observer.observe(document.body, { attributes: true, childList: true, subtree: true, characterData: true })
  setTimeout(() => { observer.disconnect(); resolve({ seconds: ${seconds}, total, top: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 25) }) }, ${seconds * 1000})
})`)

// Browser-wide memory-infra dump: per-process allocator breakdown (malloc, v8, blink_gc, partition_alloc, gpu, ...), sizes in bytes.
export const memoryDumpSummary = async (browser: Cdp) => {
  const events = await traceStart(browser, "-*,disabled-by-default-memory-infra")
  await browser.send("Tracing.requestMemoryDump", { deterministic: true, levelOfDetail: "detailed" })
  await traceEnd(browser)

  return events.filter((event) => event.ph === "v").map((event) => ({
    pid: event.pid,
    privateFootprintBytes: event.args?.dumps?.process_totals?.private_footprint_bytes === undefined ? null : parseInt(event.args.dumps.process_totals.private_footprint_bytes, 16),
    allocators: Object.fromEntries(Object.entries(event.args?.dumps?.allocators ?? {})
      .filter(([name]) => name.split("/").length <= 2 && !name.startsWith("shared_memory/") && !name.startsWith("global/") && !name.startsWith("leveldatabase/") && !name.startsWith("sqlite/"))
      .map(([name, value]: [string, any]) => [name, parseInt(value.attrs?.size?.value ?? value.attrs?.effective_size?.value ?? "0", 16)])),
  }))
}

// Collects trace events between start and end; categories are comma separated.
export const traceStart = async (cdp: Cdp, categories: string) => {
  const events: any[] = []
  cdp.on("Tracing.dataCollected", (params) => { events.push(...params.value) })
  await cdp.send("Tracing.start", { traceConfig: { recordMode: "recordAsMuchAsPossible", includedCategories: categories.split(",") }, transferMode: "ReportEvents" })

  return events
}

export const traceEnd = async (cdp: Cdp) => {
  const done = new Promise<void>((resolve) => cdp.on("Tracing.tracingComplete", () => resolve()))
  await cdp.send("Tracing.end")
  await done
}
