#!/usr/bin/env bun
// Attribution run for the web build: load trace, heap snapshots, memory dumps, CPU profile while playing.
// Usage: bun tools/performance/profile/profile-web.ts --out <abs dir> [--play-seconds 60] [--profile-seconds 30]
// Needs a production build in dist/client (bun x vite build) and the 30-track fixture.
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { $ } from "bun"
import type { z } from "zod"
import { browserCommand, buildBrowserRuntime, waitForBrowserValue, withProductionBrowserServer } from "../browser-harness"
import { thirtyTrackArchiveName } from "../30-track/spec"
import { connectCdp, evaluate, heapSnapshotToFile, memoryDumpSummary, observeMutations, pageSocketUrl, traceEnd, traceStart, type Cdp } from "./cdp"

const root = path.resolve(import.meta.dir, "../../..")
const arg = (name: string, fallback: string) => Bun.argv[Bun.argv.indexOf(name) + 1] ?? fallback
const out = arg("--out", "")
const playSeconds = Number(arg("--play-seconds", "60"))
const profileSeconds = Number(arg("--profile-seconds", "30"))
const port = 9333

if (!path.isAbsolute(out)) throw new Error("--out must be absolute")

const save = (name: string, value: z.core.util.JSONType) => writeFile(path.join(out, name), JSON.stringify(value))

const rendererPid = async () => {
  const rows = (await $`ps -axo pid=,rss=,command=`.text()).split("\n")

  const renderers = rows.filter((row) => row.includes("chrome-headless-shell") && row.includes("--type=renderer"))
    .map((row) => row.trim().split(/\s+/)).map((cells) => ({ pid: Number(cells[0]), rss: Number(cells[1]) }))

  return renderers.sort((a, b) => b.rss - a.rss)[0]?.pid ?? 0
}

const processTable = async () => (await $`ps -axo pid=,ppid=,rss=,%cpu=,command=`.text()).split("\n").filter((row) => row.includes("chrome-headless-shell")).map((row) => row.trim().slice(0, 200)).join("\n")

const state = async (cdp: Cdp, browser: Cdp, label: string, pid: number) => {
  await cdp.send("HeapProfiler.collectGarbage")
  const heap = await cdp.send("Runtime.getHeapUsage")
  const dom = await cdp.send("Memory.getDOMCounters")
  const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((metric: any) => [metric.name, metric.value]))
  const audio = await evaluate(cdp, "window.__profileAudio()")
  await save(`state-${label}.json`, { heap, dom, metrics, audio, ps: await processTable() })
  await save(`memory-dump-${label}.json`, await memoryDumpSummary(browser))
  await $`footprint -p ${pid} > ${path.join(out, `footprint-${label}.txt`)}`.nothrow().quiet()
  await $`vmmap -summary ${pid} > ${path.join(out, `vmmap-${label}.txt`)}`.nothrow().quiet()
  await heapSnapshotToFile(cdp, `/tmp/perf-profile/heap-web-${label}.heapsnapshot`)
}

const main = async () => {
  await mkdir(out, { recursive: true })
  const archivePath = path.join(root, "tools/performance/fixtures", thirtyTrackArchiveName)
  const runtimePath = await buildBrowserRuntime({ entrypoint: path.join(import.meta.dir, "profile-runtime.ts"), name: "profile-runtime" })
  const session = `daw-profile-web-${crypto.randomUUID()}`
  process.env.AGENT_BROWSER_ARGS = `--enable-precise-memory-info,--remote-debugging-port=${port}`

  await withProductionBrowserServer(path.join(root, "dist/client"), runtimePath, async (server) => {
    try {
      await browserCommand(session, ["set", "viewport", "1440", "900"])
      await browserCommand(session, ["open", server.url.toString()])
      await waitForBrowserValue(session, "window.__thirtyTrackBenchmark", 30_000)
      const cdp = await connectCdp(await pageSocketUrl(port, server.url.origin))
      const browser = await connectCdp((await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl)

      // Phase 1: cold load to interactive editor with trace + CPU profile.
      await cdp.send("Network.enable")
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true })
      await cdp.send("Profiler.enable")
      await cdp.send("Profiler.setSamplingInterval", { interval: 200 })
      await cdp.send("Profiler.start")
      const events = await traceStart(cdp, "devtools.timeline,v8,v8.compile,blink.user_timing,disabled-by-default-v8.compile,loading")
      await cdp.send("Page.reload", { ignoreCache: true })
      await Bun.sleep(300)
      await waitForBrowserValue(session, "[...document.querySelectorAll('button')].some((e)=>e.textContent?.trim()==='New project') ? true : null", 30_000)
      const landingMs = Number(await evaluate(cdp, "performance.now()"))
      await browserCommand(session, ["eval", "[...document.querySelectorAll('button')].find((e)=>e.textContent?.trim()==='New project').click()"])
      await waitForBrowserValue(session, "location.search.includes('projectId=') && document.querySelector('[data-timeline-ruler=\"1\"]') !== null ? true : null", 60_000)
      const editorMs = Number(await evaluate(cdp, "performance.now()"))
      await traceEnd(cdp)
      const loadProfile = (await cdp.send("Profiler.stop")).profile
      const nav = await evaluate(cdp, "JSON.stringify({nav: performance.getEntriesByType('navigation')[0], paint: performance.getEntriesByType('paint'), res: performance.getEntriesByType('resource').map(r=>({n:r.name.split('/').pop(),s:r.transferSize,e:r.encodedBodySize,d:r.duration,st:r.startTime,rs:r.responseEnd}))})")
      await save("load-trace.json", events)
      await save("load-profile.cpuprofile", loadProfile)
      await save("load-timing.json", { landingMs, editorMs, nav: JSON.parse(nav) })
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: false })

      // Phase 2: import the 30-track fixture (same flow as the baseline).
      const starterUrl = await browserCommand(session, ["get", "url"])
      await browserCommand(session, ["upload", "input[accept='.dawproject,application/vnd.dawproject,application/zip']", archivePath])
      await browserCommand(session, ["wait", "--url", "**projectId=**", "--timeout", "60000"])
      await waitForBrowserValue(session, `(()=>{const id=new URL(location.href).searchParams.get('projectId');return id && id!==${JSON.stringify(new URL(starterUrl).searchParams.get("projectId"))} && document.querySelectorAll('[aria-label^="Select track "]').length===31 && document.querySelectorAll('[title$=" Clip"]').length===31 ? true : null})()`, 90_000)
      await Bun.sleep(3000)
      const pid = await rendererPid()
      await writeFile(path.join(out, "renderer-pid.txt"), String(pid))
      await cdp.send("Performance.enable")
      await state(cdp, browser, "open", pid)

      // Phase 3: play, CPU profile and thread sample.
      await browserCommand(session, ["find", "role", "button", "click", "--name", "Play"])
      await waitForBrowserValue(session, "document.querySelector(\"button[aria-label='Pause']\") !== null ? true : null", 30_000)
      await Bun.sleep(5000)
      await cdp.send("Profiler.setSamplingInterval", { interval: 500 })
      await cdp.send("Profiler.start")
      const gcEvents = await traceStart(cdp, "v8.gc,devtools.timeline")
      const sampling = $`sample ${pid} 10 1 -file ${path.join(out, "sample-renderer-playing.txt")}`.nothrow().quiet()
      await Bun.sleep(profileSeconds * 1000)
      await sampling
      await writeFile(path.join(out, "threads-playing.txt"), await $`ps -M -p ${pid}`.nothrow().text())
      await traceEnd(cdp)
      const playProfile = (await cdp.send("Profiler.stop")).profile
      await save("play-profile.cpuprofile", playProfile)
      const gcByName: Record<string, number> = {}
      const taskByName: Record<string, { n: number; ms: number }> = {}

      for (const event of gcEvents) {
        if (event.ph === "X" && /GC/.test(event.name)) gcByName[event.name] = (gcByName[event.name] ?? 0) + event.dur / 1000

        if (event.ph === "X" && event.dur !== undefined && ["FunctionCall", "TimerFire", "FireAnimationFrame", "RunTask", "UpdateLayoutTree", "Layout", "Paint", "HitTest", "EventDispatch", "MinorGC", "MajorGC", "V8.GC_MC_BACKGROUND_MARKING"].includes(event.name)) {
          const entry = taskByName[event.name] ?? { n: 0, ms: 0 }
          taskByName[event.name] = { n: entry.n + 1, ms: entry.ms + event.dur / 1000 }
        }
      }

      await save("play-trace-summary.json", { windowSeconds: profileSeconds, gcByName, taskByName })
      await save("play-mutations.json", await observeMutations(cdp, 5))
      await Bun.sleep(Math.max(0, (playSeconds - profileSeconds - 20) * 1000))
      await state(cdp, browser, "playing", pid)
      cdp.close()
    } finally {
      await browserCommand(session, ["close"]).catch(() => undefined)
    }
  })
}

await main()
