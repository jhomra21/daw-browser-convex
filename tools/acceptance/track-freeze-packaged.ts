#!/usr/bin/env bun
// Packaged campaign for Track Freeze of a real VST3 track (PR #165): freeze ValhallaSupermassive in the packaged desktop app,
// null-test the frozen export against the live one, back the project up, restore it in a browser and play the frozen track,
// then change the tempo there. Modelled on native-instrument-paging-packaged.ts (same launch, CDP and control-CLI approach).
//
// Needs a freshly packaged unsigned app (cd apps/desktop && bun run package), the control CLI (packages/control-cli: bun run build),
// the browser build (bun run build, served from dist/client) and the real plug-in at /Library/Audio/Plug-Ins/VST3.
// Environment: DAW_FREEZE_SCRATCH (large files and logs, default /tmp/freeze-campaign/<run>), DAW_FREEZE_CHROMIUM (browser binary),
// DAW_FREEZE_STOP_AFTER (params-discovery, params, export-a, freeze, export-b, archive: stop the desktop phase there) and
// DAW_FREEZE_ARCHIVE + DAW_FREEZE_B_WAV (run the browser phase alone on the files of an earlier desktop phase).
import { spawn } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises"
import path from "node:path"
import asar from "@electron/asar"
import { z } from "zod"
import {
  controlApprovalResultSchemaV1,
  controlCapabilitiesSchemaV2,
  controlCommitResultSchemaV1,
  controlPreviewResultSchemaV1,
  projectSnapshotSchemaV2,
} from "@daw-browser/control"
import { readWav, type Pcm } from "./ae08-wav"
import { cleanupOwnedRunDirectory, createPrivateRunDirectory } from "../performance/30-track/electron"
import { ownedV3CdpEndpoint } from "../performance/30-track/v3-import-acceptance"

const root = path.resolve(import.meta.dir, "../..")
const packagedApp = path.join(root, "apps/desktop/out/@daw-browser-desktop-darwin-arm64/@daw-browser-desktop.app")
const executable = path.join(packagedApp, "Contents/MacOS/@daw-browser-desktop")
const resources = path.join(packagedApp, "Contents/Resources")
const webRoot = path.join(root, "dist/client")
const chromiumExecutable = process.env.DAW_FREEZE_CHROMIUM ?? path.join(process.env.HOME ?? "", "Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing")
const pluginBundle = "/Library/Audio/Plug-Ins/VST3/ValhallaSupermassive.vst3"

const reportDirectory = path.join(root, "acceptance-reports/track-freeze-desktop/packaged")
const runId = `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID().slice(0, 8)}`

// Large WAVs, the archive and logs stay out of the report directory.
const scratch = process.env.DAW_FREEZE_SCRATCH ?? path.join("/tmp/freeze-campaign", runId)
const stopAfter = process.env.DAW_FREEZE_STOP_AFTER
const globalDeadline = Date.now() + 40 * 60_000

type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

type Cdp = { call: (method: string, params?: { [key: string]: Json }) => Promise<Json>; close: () => void }

type Step = { step: string; pass: boolean; metrics: Record<string, Json>; notes: string[] }

type Results = { runId: string; steps: Step[]; build?: Json; bugs: string[]; overall?: string }

const results: Results = { runId, steps: [], bugs: [] }
const evidenceFiles: string[] = []
let logPath = ""

const log = async (message: string) => {
  const line = `[${new Date().toISOString()}] ${message}`
  console.log(line)

  if (logPath) await appendFile(logPath, `${line}\n`, { mode: 0o600 })
}

const sha256 = async (file: string) => createHash("sha256").update(await readFile(file)).digest("hex")
const round = (value: number, digits = 3) => Number(value.toFixed(digits))
const db = (ratio: number) => ratio > 0 ? round(20 * Math.log10(ratio), 2) : -999

const withTimeout = async <T>(promise: Promise<T>, timeoutMs: number, label: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`Timed out at "${label}" after ${timeoutMs} ms`)), timeoutMs) })

  try { return await Promise.race([promise, timeout]) } finally { if (timer) clearTimeout(timer) }
}

const remaining = (fallback: number) => Math.max(1, Math.min(fallback, globalDeadline - Date.now()))

const waitFor = async (condition: () => Promise<boolean>, timeoutMs: number, label: string) => {
  const deadline = Math.min(Date.now() + timeoutMs, globalDeadline)
  await log(`wait ${label}`)

  while (Date.now() < deadline) {
    if (await condition()) { await log(`ready ${label}`);

 return }

    await Bun.sleep(250)
  }

  throw new Error(`Timed out waiting for ${label}`)
}

const unwrap = (value: Json) => z.object({ data: z.json() }).passthrough().parse(value).data

const command = async (profile: string, args: string[], input?: Json) => {
  const label = `daw-control ${args.join(" ")}`

  const child = Bun.spawn(["bun", path.join(root, "packages/control-cli/dist/daw-control.js"), ...args], {
    cwd: root,
    env: { ...process.env, DAW_DESKTOP_USER_DATA: profile, DAW_CONTROL_AUTH_PATH: path.join(profile, "control-auth.json") },
    stdout: "pipe", stderr: "pipe", stdin: input === undefined ? "ignore" : "pipe",
  })

  if (input !== undefined && child.stdin) { child.stdin.write(`${JSON.stringify(input)}\n`); child.stdin.end() }

  const finished = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])

  try {
    const [stdout, stderr, exitCode] = await withTimeout(finished, remaining(60_000), label)

    if (exitCode !== 0) throw new Error(`${label} failed: ${stderr.slice(0, 700)}`)

    return unwrap(JSON.parse(stdout))
  } catch (error) {
    child.kill("SIGKILL")
    throw error
  }
}

const cdpConnect = (endpoint: string, targetId: string) => new Promise<Cdp>((resolve, reject) => {
  const socket = new WebSocket(endpoint)
  let sequence = 1
  let sessionId = ""
  const pending = new Map<number, { resolve: (value: Json) => void; reject: (error: Error) => void }>()
  const connectTimer = setTimeout(() => { socket.close(); reject(new Error("CDP connect timed out")) }, remaining(15_000))

  socket.addEventListener("open", () => {
    const id = sequence++
    pending.set(id, { resolve: () => undefined, reject })
    socket.send(JSON.stringify({ id, method: "Target.attachToTarget", params: { targetId, flatten: true } }))
  })
  socket.addEventListener("message", (message) => {
    const parsed = z.object({
      id: z.number().optional(), result: z.json().optional(), sessionId: z.string().optional(),
      method: z.string().optional(), params: z.json().optional(),
      error: z.object({ message: z.string().optional() }).optional(),
    }).passthrough().parse(JSON.parse(String(message.data)))

    if (parsed.id === undefined) {
      if (parsed.method === "Runtime.exceptionThrown") {
        void log(`renderer ${parsed.method}: ${JSON.stringify(parsed.params).slice(0, 600)}`)
      }

      const consoleText = JSON.stringify(parsed.params)

      if (parsed.method === "Runtime.consoleAPICalled" && /"type":"(error|warning)"/.test(consoleText) && !/Failed to fetch/.test(consoleText)) void log(`renderer console: ${consoleText.slice(0, 600)}`)

      return
    }

    const request = pending.get(parsed.id)

    if (!request) return
    pending.delete(parsed.id)

    if (parsed.error) { request.reject(new Error(parsed.error.message ?? "CDP request failed"));

 return }

    if (!sessionId) {
      sessionId = z.object({ sessionId: z.string() }).parse(parsed.result).sessionId
      socket.send(JSON.stringify({ id: sequence++, method: "Page.enable", sessionId }))
      socket.send(JSON.stringify({ id: sequence++, method: "Runtime.enable", sessionId }))
      clearTimeout(connectTimer)
      resolve({
        call: (method, params = {}) => withTimeout(new Promise<Json>((done, fail) => {
          const callId = sequence++
          pending.set(callId, { resolve: done, reject: fail })
          socket.send(JSON.stringify({ id: callId, method, params, sessionId }))
        }), remaining(60_000), `CDP ${method}`),
        close: () => socket.close(),
      })

      return
    }

    request.resolve(parsed.result ?? null)
  })
  socket.addEventListener("error", () => reject(new Error("CDP connection failed")))
})

const evaluate = async (cdp: Cdp, expression: string) => {
  const parsed = z.object({
    result: z.object({ value: z.json().optional() }).passthrough(),
    exceptionDetails: z.object({ text: z.string().optional(), exception: z.object({ description: z.string().optional() }).passthrough().optional() }).passthrough().optional(),
  }).passthrough().parse(await cdp.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }))

  if (parsed.exceptionDetails) throw new Error(`Renderer evaluation failed: ${parsed.exceptionDetails.exception?.description ?? parsed.exceptionDetails.text ?? expression}`)

  return parsed.result.value ?? null
}

const screenshot = async (cdp: Cdp, name: string, directory = reportDirectory) => {
  const response = z.object({ data: z.string() }).parse(await cdp.call("Page.captureScreenshot", { format: "png", fromSurface: true }))
  await writeFile(path.join(directory, name), Buffer.from(response.data, "base64"))

  if (directory === reportDirectory) evidenceFiles.push(name)
  await log(`screenshot ${name}`)
}

// Real key events (not synthetic DOM events) so the product's own shortcut handler sees them.
const pressKey = async (cdp: Cdp, key: string, code: string, keyCode: number, modifiers = 0) => {
  await cdp.call("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: keyCode, modifiers })
  await cdp.call("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: keyCode, modifiers })
}

const modifier = { alt: 1, ctrl: 2, meta: 4, shift: 8 }

const clickProjectDashboardNewProject = async (cdp: Cdp) => {
  await waitFor(async () => (await evaluate(cdp, `[...document.querySelectorAll('button')].some(b=>b.textContent?.trim()==='New project')`)) === true, 90_000, "project dashboard")
  // A click right after first paint can fail with "This local project could not be created." (see bd3e3cf48): click again while it shows.
  let lastClick = 0

  await waitFor(async () => {
    const state = await evaluate(cdp, `document.querySelector('[data-timeline-ruler="1"]')&&new URL(location.href).searchParams.get('projectId')?'ready':document.body.innerText.includes('This local project could not be created.')?'failed':'idle'`)

    if (state === "ready") return true

    if ((lastClick === 0 || state === "failed") && Date.now() - lastClick > 2_000) {
      lastClick = Date.now()
      await evaluate(cdp, `([...document.querySelectorAll('button')].find(b=>b.textContent?.trim()==='New project'))?.click()`)
    }

    return false
  }, 90_000, "new project")

  const projectId = new URL(String(await evaluate(cdp, "location.href"))).searchParams.get("projectId")

  if (!projectId) throw new Error("New project id missing")

  return projectId
}

// ---- audio analysis -------------------------------------------------------------------------------------------------------

const stats = (samples: Float32Array) => {
  let peak = 0
  let square = 0

  for (const sample of samples) { peak = Math.max(peak, Math.abs(sample)); square += sample * sample }

  return { peak, rms: Math.sqrt(square / Math.max(1, samples.length)) }
}

const firstAudibleFrame = (pcm: Pcm, threshold = 1e-3) => {
  const frames = pcm.samples.length / pcm.channels

  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < pcm.channels; channel++) if (Math.abs(pcm.samples[frame * pcm.channels + channel] ?? 0) > threshold) return frame
  }

  return -1
}

const lastAudibleFrame = (pcm: Pcm, threshold = 1e-4) => {
  for (let frame = pcm.samples.length / pcm.channels - 1; frame >= 0; frame--) {
    for (let channel = 0; channel < pcm.channels; channel++) if (Math.abs(pcm.samples[frame * pcm.channels + channel] ?? 0) > threshold) return frame
  }

  return -1
}

// Residual of b against a, with b delayed by `lagFrames` (positive lag: b is later). Compared over the overlap.
const residual = (a: Pcm, b: Pcm, lagFrames: number) => {
  const channels = Math.min(a.channels, b.channels)
  const frames = Math.min(a.samples.length / a.channels, b.samples.length / b.channels) - Math.abs(lagFrames)
  const diff = new Float32Array(Math.max(0, frames) * channels)
  const reference = new Float32Array(diff.length)

  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const left = a.samples[(frame + Math.max(0, lagFrames)) * a.channels + channel] ?? 0
      const right = b.samples[(frame + Math.max(0, -lagFrames)) * b.channels + channel] ?? 0
      diff[frame * channels + channel] = left - right
      reference[frame * channels + channel] = left
    }
  }

  const d = stats(diff)
  const r = stats(reference)

  return { frames, residualRmsDb: db(d.rms / Math.max(1e-12, r.rms)), residualPeak: d.peak, referenceRms: r.rms, referencePeak: r.peak }
}

const sliceSeconds = (pcm: Pcm, fromSec: number, toSec: number): Pcm => ({
  ...pcm,
  samples: pcm.samples.subarray(Math.round(fromSec * pcm.sampleRate) * pcm.channels, Math.min(pcm.samples.length, Math.round(toSec * pcm.sampleRate) * pcm.channels)),
})

const nullTest = (a: Pcm, b: Pcm) => {
  const lagZero = residual(a, b, 0)
  let best = { lag: 0, ...lagZero }

  if (lagZero.residualRmsDb < -100) return finishNull(a, b, lagZero, best)

  // Alignment search of +-50 ms on the first second only, to keep the brute force small.
  const search = Math.round(a.sampleRate * 0.05)
  const head = (pcm: Pcm): Pcm => ({ ...pcm, samples: pcm.samples.subarray(0, pcm.sampleRate * pcm.channels) })

  for (let lag = -search; lag <= search; lag += 1) {
    const candidate = residual(head(a), head(b), lag)

    if (candidate.residualRmsDb < best.residualRmsDb) best = { lag, ...candidate }
  }

  return finishNull(a, b, lagZero, best)
}

const finishNull = (a: Pcm, b: Pcm, lagZero: ReturnType<typeof residual>, best: { lag: number; residualRmsDb: number }) => {
  return {
    a: { ...stats(a.samples), frames: a.samples.length / a.channels, sampleRate: a.sampleRate, channels: a.channels },
    b: { ...stats(b.samples), frames: b.samples.length / b.channels },
    lagZero: { residualRmsDb: lagZero.residualRmsDb, residualPeak: lagZero.residualPeak, frames: lagZero.frames },
    bestLagWithinFiftyMs: { lagFrames: best.lag, residualRmsDb: best.residualRmsDb },
    firstAudibleFrameA: firstAudibleFrame(a),
    firstAudibleFrameB: firstAudibleFrame(b),
    lastAudibleFrameA: lastAudibleFrame(a),
    lastAudibleFrameB: lastAudibleFrame(b),
  }
}

// ---- desktop app ----------------------------------------------------------------------------------------------------------

const buildIdentity = async () => {
  const asar = path.join(resources, "app.asar")
  const host = path.join(resources, "daw-audio-host-macos")
  const [asarStat, hostStat] = await Promise.all([stat(asar), stat(host)])
  const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root }).stdout.toString().trim()

  return {
    gitHead: head,
    asarBytes: asarStat.size, asarMtime: asarStat.mtime.toISOString(), asarSha256: await sha256(asar),
    nativeHostBytes: hostStat.size, nativeHostSha256: await sha256(host),
    pluginBundle, pluginInfoPlist: createHash("sha256").update(await readFile(path.join(pluginBundle, "Contents/Info.plist"))).digest("hex"),
  }
}

type App = { cdp: Cdp; profile: string; quit: () => Promise<void> }

const nativeEvents = path.join(scratch, "native-events")

const launchApp = async (): Promise<App> => {
  await mkdir(nativeEvents, { recursive: true, mode: 0o700 })
  const runDirectory = await createPrivateRunDirectory("/tmp")
  const profile = path.join(runDirectory, "profile")
  await mkdir(profile, { mode: 0o700 })

  const app = spawn(executable, ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`], {
    cwd: root, detached: true, stdio: ["ignore", "ignore", "ignore"],
    env: { ...process.env, DAW_DESKTOP_USER_DATA: profile, DAW_AE08_EVIDENCE_DIR: nativeEvents },
  })

  if (!app.pid) throw new Error("Packaged app did not start")
  const closed = new Promise<void>((resolve) => app.once("close", () => resolve()))
  await log(`app started pid=${app.pid}`)
  let owned: { endpoint: string; targetId: string } | undefined
  const endpointDeadline = Date.now() + 60_000

  while (!owned && Date.now() < endpointDeadline) {
    try {
      const endpoint = (await ownedV3CdpEndpoint(profile, app.pid, executable)).endpoint
      const list = await (await fetch(endpoint.replace("ws://", "http://").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json()
      const targets = z.array(z.object({ id: z.string(), type: z.string(), url: z.string() }).passthrough()).parse(list)
      const targetId = targets.find((item) => item.type === "page" && item.url.startsWith("daw://app/"))?.id

      if (targetId) owned = { endpoint, targetId }
    } catch { /* the app is still starting */ }

    if (!owned) await Bun.sleep(250)
  }

  if (!owned) throw new Error("Packaged renderer/CDP endpoint did not become ready")
  const cdp = await cdpConnect(owned.endpoint, owned.targetId)

  return {
    cdp, profile,
    quit: async () => {
      await cdp.call("Runtime.evaluate", { expression: "window.close()", returnByValue: true }).catch(() => undefined)
      cdp.close()
      await Promise.race([closed, Bun.sleep(15_000)])

      // Only the process this harness started.
      if (app.exitCode === null && app.signalCode === null) { app.kill("SIGTERM"); await Promise.race([closed, Bun.sleep(5_000)]) }

      await cleanupOwnedRunDirectory(runDirectory, [])
      await log("app quit")
    },
  }
}

const mutate = async (profile: string, projectId: string, actions: Json[]) => {
  const snapshot = projectSnapshotSchemaV2.parse(await command(profile, ["snapshot-v2", projectId, "--target", "host"]))
  const request = { version: "v1", projectId, expectedRevision: snapshot.project.revision, actions }
  const preview = controlPreviewResultSchemaV1.parse(await command(profile, ["preview", "--request", "-", "--target", "host"], request))

  const approval = preview.approval?.required
    ? controlApprovalResultSchemaV1.parse(await command(profile, ["approval", "--request", "-", "--target", "host"], request)).approvalToken
    : undefined

  const commit = { ...request, idempotencyKey: `freeze-campaign-${randomUUID()}` }

  return controlCommitResultSchemaV1.parse(await command(profile, ["commit", "--request", "-", "--target", "host"], approval ? { ...commit, approvalToken: approval } : commit))
}

const snapshotOf = async (profile: string, projectId: string) => projectSnapshotSchemaV2.parse(await command(profile, ["snapshot-v2", projectId, "--target", "host"]))

const exportJob = async (profile: string, file: string, endSec: number) => {
  const request = {
    mode: "mixdown", format: "wav", destination: { kind: "file", path: file },
    range: { mode: "custom", startSec: 0, endSec },
    render: { sampleRate: 48000, channels: 2, normalization: { mode: "none" }, tail: { mode: "none" } },
    encoding: { wav: { codec: "pcm-f32", dither: "none" } },
  }

  const job = z.record(z.string(), z.json()).parse(await command(profile, ["host", "export", "--request", "-"], request))
  const jobId = z.string().safeParse(job.jobId).success ? z.string().parse(job.jobId) : undefined
  const status = async () => z.object({ status: z.json().optional(), job: z.object({ id: z.string() }).passthrough().optional() }).passthrough().parse(await command(profile, ["host", "export-status"]))

  if (jobId) {
    await waitFor(async () => { const s = await status();

 return s.job?.id === jobId && ["completed", "failed", "canceled"].includes(String(s.status)) }, 300_000, `export ${path.basename(file)}`)
    const final = await status()

    if (final.status !== "completed") throw new Error(`Native export did not complete: ${JSON.stringify(final)}`)
  }

  return readWav(file)
}

const trackSelector = (index: number, name: string) => `button[aria-label="Select track ${index + 1}: ${name}"]`

const selectTrack = async (cdp: Cdp, index: number, name: string) => {
  await waitFor(async () => (await evaluate(cdp, `Boolean(document.querySelector(${JSON.stringify(trackSelector(index, name))}))`)) === true, 30_000, `track selector ${name}`)
  await evaluate(cdp, `document.querySelector(${JSON.stringify(trackSelector(index, name))}).click()`)
}

const reload = async (cdp: Cdp) => {
  await evaluate(cdp, "location.reload()").catch(() => undefined)
  await Bun.sleep(2_500)
  await waitFor(async () => (await evaluate(cdp, `Boolean(document.querySelector('[data-timeline-ruler="1"]'))`).catch(() => false)) === true, 60_000, "timeline after reload")
}

const uiText = async (cdp: Cdp) => String(await evaluate(cdp, "document.body.innerText"))

// The trust acknowledgement, catalog scan and insertion run through the product's own UI, as in ae-08-live-graph.ts.
const insertValhalla = async (cdp: Cdp, trackIndex: number, trackName: string) => {
  const browser = `[data-timeline-left-browser="1"]`
  await evaluate(cdp, `(()=>{const url=new URL(location.href);url.searchParams.set('dashboard','plugins');history.pushState(null,'',url);window.dispatchEvent(new PopStateEvent('popstate'));return true})()`)
  await waitFor(async () => (await evaluate(cdp, `Boolean(document.body.textContent?.includes('VST3 Plug-ins'))`)) === true, 30_000, "plug-ins dashboard")
  await evaluate(cdp, `(()=>{const input=document.querySelector('input[type=checkbox]');if(!(input instanceof HTMLInputElement))throw new Error('Trust acknowledgement unavailable');if(!input.checked)input.click();return true})()`)
  await waitFor(async () => (await evaluate(cdp, `(()=>{const row=[...document.querySelectorAll('[role="dialog"] *')].find(e=>e.textContent?.trim()==='Catalog scan');return Boolean(row?.parentElement?.textContent?.match(/[1-9]\\d* VST3 bundles? discovered/))})()`)) === true, 90_000, "catalog scan")
  await screenshot(cdp, "01-plugin-trust-and-scan.png")
  await pressKey(cdp, "Escape", "Escape", 27)
  await waitFor(async () => (await evaluate(cdp, `Boolean(document.querySelector('${browser}'))`)) === true, 30_000, "timeline after dashboard")
  await selectTrack(cdp, trackIndex, trackName)
  await evaluate(cdp, `document.querySelector(${JSON.stringify(`${browser} > div:first-child button:nth-child(2)`)}).click()`)
  // The packaged browser model persists the tab change but can leave the displayed tree stale until the product reloads.
  await reload(cdp)
  await waitFor(async () => (await evaluate(cdp, `document.querySelector(${JSON.stringify(`${browser} input[type="search"]`)})?.getAttribute('placeholder')==='Search effects'`)) === true, 60_000, "effects browser")
  await selectTrack(cdp, trackIndex, trackName)
  const entry = `[...document.querySelectorAll('${browser} button')].find(b=>b.textContent?.trim()==='ValhallaSupermassive')`
  await waitFor(async () => (await evaluate(cdp, `(()=>{const b=${entry};return Boolean(b&&!b.disabled)})()`)) === true, 90_000, "ValhallaSupermassive enabled in the effects browser")
  await evaluate(cdp, `${entry}.click()`)
  await waitFor(async () => (await evaluate(cdp, `Boolean(document.querySelector('[data-external-effect-id]'))`)) === true, 60_000, "ValhallaSupermassive device card")
}

const readFreezeRows = async (cdp: Cdp, projectId: string) => evaluate(cdp, `(async()=>{
  const open=indexedDB.open('daw-browser-project-'+${JSON.stringify(projectId)});
  const database=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error)});
  const rows=await new Promise((resolve,reject)=>{const request=database.transaction('entities').objectStore('entities').getAll();request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error)});
  database.close();
  return JSON.stringify(rows.filter(row=>row.kind==='track-freeze'));
})()`)

const pullBase64Chunks = async (cdp: Cdp, expression: string, totalBytes: number) => {
  const parts: Buffer[] = []
  const slice = 192 * 1024

  for (let offset = 0; offset < totalBytes; offset += slice) {
    parts.push(Buffer.from(String(await evaluate(cdp, `(${expression})(${offset},${Math.min(totalBytes, offset + slice)})`)), "base64"))
  }

  return Buffer.concat(parts)
}

const record = (step: string, pass: boolean, metrics: Record<string, Json>, notes: string[] = []) => {
  results.steps.push({ step, pass, metrics, notes })

  return log(`${pass ? "PASS" : "FAIL"} ${step} ${JSON.stringify(metrics).slice(0, 600)}`)
}

const writeEvidence = async (overall: string) => {
  results.overall = overall
  await writeFile(path.join(reportDirectory, "results.json"), JSON.stringify(results, null, 2))
  const rows = results.steps.map((s) => `| ${s.step} | ${s.pass ? "PASS" : "FAIL"} |`).join("\n")

  const body = `# Packaged Track Freeze campaign: real VST3 (ValhallaSupermassive)\n\n**Overall:** ${overall}\n\nRun \`${runId}\`. Build: \`${JSON.stringify(results.build)}\`\n\n| Step | Result |\n|---|---|\n${rows}\n\n` +
    results.steps.map((s) => `## ${s.step}: ${s.pass ? "PASS" : "FAIL"}\n\n\`\`\`json\n${JSON.stringify(s.metrics, null, 2)}\n\`\`\`\n${s.notes.map((n) => `- ${n}`).join("\n")}\n`).join("\n") +
    `\n## Bugs\n\n${results.bugs.length ? results.bugs.map((b) => `- ${b}`).join("\n") : "None recorded."}\n\n## Evidence\n\n${evidenceFiles.map((f) => `- \`${f}\``).join("\n")}\n`

  await writeFile(path.join(reportDirectory, "report.md"), body)
}

const stopHere = (name: string) => stopAfter === name

const dump = async (name: string, value: Json) => {
  const file = path.join(scratch, name)
  await writeFile(file, JSON.stringify(value, null, 2), { mode: 0o600 })
}

const leadName = "Freeze Lead"
const plainName = "Plain Pad"
const phraseSeconds = 2

// The freeze keeps a tail of at most 10 s past the clip, so the frozen segment is 12 s long. The exports run 4 s past it: the live
// render keeps ringing there and the frozen one must not.
const frozenSegmentSeconds = phraseSeconds + 10
const exportSeconds = frozenSegmentSeconds + 4

// Clips stay fixed in seconds (docs/track-freeze.md, Tempo): below the freeze tempo the phrase clip ends at its own end and the
// rendered tail (the segment after the phrase) plays from there, stretched; at or above it the whole segment is stretched.
const expectedFrozenEndSec = (renderedBpm: number, bpm: number) => (
  bpm < renderedBpm ? phraseSeconds + (frozenSegmentSeconds - phraseSeconds) * renderedBpm / bpm : frozenSegmentSeconds * renderedBpm / bpm
)

// The capture must outlast the load-dependent wait for the stretch (seen up to 5 s) plus the audio itself.
const stretchedCaptureSeconds = (renderedBpm: number, bpm: number) => Math.ceil(expectedFrozenEndSec(renderedBpm, bpm)) + 9

const endsAtExpected = (lastAudibleSec: number, renderedBpm: number, bpm: number) => {
  const expected = expectedFrozenEndSec(renderedBpm, bpm)

  return lastAudibleSec >= expected - 1
}

const createValhallaProject = async (app: App, recordSteps: boolean) => {
  const { cdp, profile } = app
  const projectId = await clickProjectDashboardNewProject(cdp)
  const capabilities = controlCapabilitiesSchemaV2.parse(await command(profile, ["capabilities-v2", "--target", "host"]))
  const required = ["track.create", "instrument.set", "clip.midi.create", "track.mix.set", "external-plugin.parameters.set"]
  const missing = required.filter((kind) => !capabilities.actionKinds.includes(kind))

  if (missing.length) throw new Error(`Project control does not advertise: ${missing.join(", ")}`)

  // Step 1: project with a synth MIDI track, a plain synth track, then ValhallaSupermassive through the product UI.
  const leadRef = `lead-${randomUUID()}`
  const plainRef = `plain-${randomUUID()}`
  const phrase = [60, 64, 67, 72].map((pitch, index) => ({ id: `lead-note-${index}`, beat: index, length: 0.75, pitch, velocity: 0.9 }))

  await mutate(profile, projectId, [
    { kind: "track.create", clientRef: leadRef, name: leadName, trackKind: "instrument" },
    { kind: "instrument.set", target: { kind: "track", track: { source: "client", clientRef: leadRef } }, instrumentKind: "synth" },
    { kind: "clip.midi.create", clientRef: `lead-clip-${randomUUID()}`, track: { source: "client", clientRef: leadRef }, name: "Lead phrase", startSec: 0, duration: phraseSeconds, wave: "sawtooth", notes: phrase },
    { kind: "track.create", clientRef: plainRef, name: plainName, trackKind: "instrument" },
    { kind: "instrument.set", target: { kind: "track", track: { source: "client", clientRef: plainRef } }, instrumentKind: "synth" },
    { kind: "clip.midi.create", clientRef: `plain-clip-${randomUUID()}`, track: { source: "client", clientRef: plainRef }, name: "Plain bass", startSec: 0, duration: phraseSeconds, wave: "sine", notes: [{ id: "plain-note-0", beat: 0, length: 3, pitch: 43, velocity: 0.7 }] },
  ])

  const trackIndex = (await snapshotOf(profile, projectId)).tracks.findIndex((track) => track.name === leadName)

  if (trackIndex < 0) throw new Error("Lead track missing from the snapshot")
  await reload(cdp)
  await insertValhalla(cdp, trackIndex, leadName)

  const afterInsert = await snapshotOf(profile, projectId)
  await dump("snapshot-after-insert.json", afterInsert)
  const lead = afterInsert.tracks.find((track) => track.name === leadName)
  const processor = afterInsert.processors.find((entry) => entry.processor.kind === "external-vst3" && "trackId" in entry.target && entry.target.trackId === lead?.id)

  if (!lead || !processor || processor.processor.kind !== "external-vst3") throw new Error("ValhallaSupermassive is not in the snapshot on the lead track")

  const instances = await command(profile, ["host", "vst-instances", projectId])
  await dump("vst-instances.json", instances)
  const instanceId = z.object({ instances: z.array(z.object({ instanceId: z.string() }).passthrough()) }).passthrough().parse(instances).instances[0]?.instanceId

  if (!instanceId) throw new Error("host.vst.instances lists no instance")
  const parameters = await command(profile, ["host", "vst-parameters", projectId, instanceId])
  await dump("vst-parameters.json", parameters)

  if (recordSteps) await record("1-project-and-plugin", true, { projectId, leadTrackId: lead.id, processorId: processor.id, instanceId, parameterCount: processor.processor.params.parameters.length })

  if (recordSteps) await screenshot(cdp, "02-project-with-valhalla.png")


  return { projectId, leadId: lead.id, processorId: processor.id, trackIndex }
}

const desktopPhase = async (): Promise<Handoff | undefined> => {
  const app = await launchApp()
  const { cdp } = app
  let handoff: Handoff | undefined

  try {
    const { projectId, leadId, processorId, trackIndex } = await createValhallaProject(app, true)

    if (stopHere("params-discovery")) return

    handoff = await finishCampaign(app, projectId, leadId, processorId, trackIndex)
  } catch (error) {
    await screenshot(cdp, "failure.png", scratch).catch(() => undefined)
    await writeFile(path.join(scratch, "failure-ui.txt"), await uiText(cdp).catch(() => "UI text unavailable"))
    throw error
  } finally {
    await app.quit()
  }

  return handoff
}

const paramIds = { mix: 48, feedback: 54, density: 55 }

const setParameters = async (profile: string, projectId: string, leadId: string, processorId: string, changes: { parameterId: number; normalizedValue: number }[]) => {
  await mutate(profile, projectId, [{
    kind: "external-plugin.parameters.set",
    target: { kind: "track", track: { source: "persisted", id: leadId } },
    processor: { source: "persisted", id: processorId },
    changes,
  }])
}

const freezeShortcut = (cdp: Cdp) => pressKey(cdp, "f", "KeyF", 70, modifier.meta | modifier.alt | modifier.shift)

const freezeRecord = async (cdp: Cdp, projectId: string) => z.array(z.object({ id: z.string(), value: z.json() }).passthrough()).parse(JSON.parse(String(await readFreezeRows(cdp, projectId))))

const freezeTrackThroughShortcut = async (cdp: Cdp, projectId: string, trackIndex: number) => {
  await selectTrack(cdp, trackIndex, leadName)
  const started = Date.now()
  await freezeShortcut(cdp)

  await waitFor(async () => {
    if ((await freezeRecord(cdp, projectId)).length > 0) return true
    const text = await uiText(cdp)

    if (/Freeze Track/.test(text) && /refused|cannot|could not|failed/i.test(text)) throw new Error(`Freeze reported a problem in the UI: ${text.slice(0, 400)}`)

    return false
  }, 300_000, "freeze record")
  const seconds = (Date.now() - started) / 1000
  await waitFor(async () => (await evaluate(cdp, `document.body.innerText.includes('Frozen ·')`)) === true, 30_000, "frozen badge")

  return { seconds, rows: await freezeRecord(cdp, projectId) }
}

const finishCampaign = async (app: App, projectId: string, leadId: string, processorId: string, trackIndex: number): Promise<Handoff | undefined> => {
  const { cdp, profile } = app
  // Long, audible tail: mostly wet, high feedback, dense.
  const tailSettings = [{ parameterId: paramIds.mix, normalizedValue: 0.8 }, { parameterId: paramIds.feedback, normalizedValue: 0.85 }, { parameterId: paramIds.density, normalizedValue: 0.7 }]
  await setParameters(profile, projectId, leadId, processorId, tailSettings)
  const afterParams = await snapshotOf(profile, projectId)
  await dump("snapshot-after-params.json", afterParams)
  const overrides = afterParams.processors.find((entry) => entry.id === processorId)?.processor
  await record("1b-long-tail-settings", overrides?.kind === "external-vst3" && Object.keys(overrides.params.parameterOverrides).length >= 3, { parameterOverrides: overrides?.kind === "external-vst3" ? overrides.params.parameterOverrides : null, settings: tailSettings })

  if (stopHere("params")) return

  // Step 2: live (unfrozen) native export.
  const wavA = path.join(scratch, "export-A-live.wav")
  const pcmA = await exportJob(profile, wavA, exportSeconds)
  const tailStats = stats(pcmA.samples.subarray(Math.round(pcmA.sampleRate * (phraseSeconds + 2)) * pcmA.channels))
  await record("2-export-A-live", pcmA.samples.some((s) => s !== 0), { file: "export-A-live.wav (kept locally)", sha256: await sha256(wavA), frames: pcmA.samples.length / pcmA.channels, ...stats(pcmA.samples), tailRmsAfterPhraseAnd2s: tailStats.rms, tailPeakAfterPhraseAnd2s: tailStats.peak, tailAudible: tailStats.rms > 1e-4 })

  if (stopHere("export-a")) return

  // Step 3: Freeze through the app's own shortcut.
  const frozen = await freezeTrackThroughShortcut(cdp, projectId, trackIndex)
  const freezeValue = z.object({ renderedBpm: z.number(), segments: z.array(z.object({ assetKey: z.string(), startSec: z.number(), durationSec: z.number(), sampleRate: z.number(), channelCount: z.number() }).catchall(z.json())), vst3: z.array(z.record(z.string(), z.json())).optional() }).passthrough().parse(frozen.rows[0]?.value)
  await dump("freeze-record.json", frozen.rows[0]?.value ?? null)
  await record("3-freeze", freezeValue.segments.length > 0, { freezeSeconds: frozen.seconds, renderedBpm: freezeValue.renderedBpm, segments: freezeValue.segments, vst3: freezeValue.vst3 ?? [] })
  await selectTrack(cdp, trackIndex, leadName)
  await waitFor(async () => (await evaluate(cdp, `Boolean(document.querySelector('[data-frozen-device-lock]'))`)) === true, 30_000, "device panel lock")
  await screenshot(cdp, "03-frozen-track-device-locked.png")

  if (stopHere("freeze")) return

  // Step 4: frozen export and null test.
  const wavB = path.join(scratch, "export-B-frozen.wav")
  const pcmB = await exportJob(profile, wavB, exportSeconds)
  const inSegment = nullTest(sliceSeconds(pcmA, 0, frozenSegmentSeconds), sliceSeconds(pcmB, 0, frozenSegmentSeconds))
  const pastSegmentA = stats(sliceSeconds(pcmA, frozenSegmentSeconds, exportSeconds).samples)
  const pastSegmentB = stats(sliceSeconds(pcmB, frozenSegmentSeconds, exportSeconds).samples)
  // B must come from the frozen file: past its end the live render still rings and the frozen one is silent.
  const fromFrozenFile = pastSegmentA.rms > 1e-5 && pastSegmentB.rms < pastSegmentA.rms / 10
  await record("4-export-B-frozen-null-test", inSegment.lagZero.residualRmsDb < -60 && fromFrozenFile, {
    file: "export-B-frozen.wav (kept locally)", sha256: await sha256(wavB), identicalBytesToA: (await sha256(wavA)) === (await sha256(wavB)),
    nullWindowSeconds: [0, frozenSegmentSeconds], inSegment, pastSegmentA, pastSegmentB, fromFrozenFile,
  }, ["Valhalla modulation was left at its default (ModDepth 0.5); the in-segment residual is the measure of whether it is time-invariant across the live and the frozen render."])

  if (stopHere("export-b")) return

  // Step 5a: the project backup, written by the product's own archive exporter (the File > Export .dawproject... function). The
  // native menu cannot be driven over CDP and its save panel is a native dialog, so the exporter module is called in the renderer.
  const chunk = asar.listPackage(path.join(resources, "app.asar"), { isPack: false }).map((entry) => entry.replaceAll("\\", "/")).find((entry) => /\/assets\/project-archive-[^/]+\.js$/.test(entry))

  if (!chunk) throw new Error("The packaged renderer has no project-archive chunk")
  const bytes = Number(await evaluate(cdp, `(async()=>{const m=await import('daw://app/assets/${path.basename(chunk)}');window.__archive=await m.exportDawProjectArchive(${JSON.stringify(projectId)});return window.__archive.size})()`))
  const archive = await pullBase64Chunks(cdp, "(o,e)=>new Promise((r)=>{const reader=new FileReader();reader.onload=()=>r(String(reader.result).split(',')[1]);reader.readAsDataURL(window.__archive.slice(o,e))})", bytes)
  const archivePath = path.join(scratch, "freeze-campaign.dawproject")
  await writeFile(archivePath, archive, { mode: 0o600 })
  const manifest = JSON.parse(Bun.spawnSync(["unzip", "-p", archivePath, "manifest.json"]).stdout.toString())
  const manifestEntities = z.object({ entities: z.array(z.object({ kind: z.string(), id: z.string() }).passthrough()), assets: z.array(z.object({ id: z.string(), sourceKind: z.string().optional() }).passthrough()), externalPluginArtifacts: z.array(z.json()) }).passthrough().parse(manifest)
  const entityKinds = [...new Set(manifestEntities.entities.map((entity) => entity.kind))].sort()
  const freezeAssetKeys = new Set(freezeValue.segments.map((segment) => segment.assetKey))
  await record("5a-backup-archive", manifestEntities.entities.some((entity) => entity.kind === "track-freeze") && manifestEntities.assets.some((asset) => freezeAssetKeys.has(asset.id)), {
    archiveBytes: bytes, archiveSha256: await sha256(archivePath), entityKinds, hasTrackFreezeEntity: manifestEntities.entities.some((entity) => entity.kind === "track-freeze"),
    freezeAssetsInManifest: manifestEntities.assets.filter((asset) => freezeAssetKeys.has(asset.id)).map((asset) => ({ id: asset.id, sourceKind: asset.sourceKind ?? null })),
    externalProcessorEntities: manifestEntities.entities.filter((entity) => /external/.test(entity.kind)).length,
  })

  return { archivePath, wavA, wavB, renderedBpm: freezeValue.renderedBpm }
}

type Handoff = { archivePath: string; wavA: string; wavB: string; renderedBpm: number }

// The tap is an AudioWorklet (audio thread), not a ScriptProcessor: a main-thread tap drops blocks when the page is busy and
// misaligns every later sample.
const tapScript = `(()=>{
  const state={rec:false,blocks:[],playAt:0,rate:0};
  window.__tap=state;
  const connect=AudioNode.prototype.connect;
  const processor='class Tap extends AudioWorkletProcessor{process(inputs){const input=inputs[0];if(input&&input[0]){const l=input[0].slice();const r=(input[1]??input[0]).slice();this.port.postMessage({l,r},[l.buffer,r.buffer])}return true}}registerProcessor("daw-tap",Tap)';
  const taps=new WeakMap();
  // Every connection into a context's destination is mirrored into one silent worklet tap that records the mix.
  const tapFor=(context)=>{
    let tap=taps.get(context);
    if(tap)return tap;
    tap={node:null,pending:[]};
    taps.set(context,tap);
    context.audioWorklet.addModule(URL.createObjectURL(new Blob([processor],{type:'text/javascript'}))).then(()=>{
      const node=new AudioWorkletNode(context,'daw-tap',{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[2]});
      node.port.onmessage=(event)=>{if(!state.rec)return;state.rate=context.sampleRate;state.blocks.push({t:performance.now(),l:event.data.l,r:event.data.r})};
      const silent=context.createGain();silent.gain.value=0;
      connect.call(node,silent);connect.call(silent,context.destination);
      tap.node=node;
      for(const source of tap.pending)connect.call(source,node);
      tap.pending=[];
    });
    return tap;
  };
  AudioNode.prototype.connect=function(destination,...rest){
    const result=connect.call(this,destination,...rest);
    if(destination instanceof AudioDestinationNode){
      const tap=tapFor(this.context);
      if(tap.node)connect.call(this,tap.node,rest[0]??0,0);else tap.pending.push(this);
    }
    return result;
  };
})()`

const startStaticServer = () => Bun.serve({
  port: 0, hostname: "127.0.0.1",
  fetch: async (request) => {
    const url = new URL(request.url)
    const requested = path.resolve(webRoot, `.${decodeURIComponent(url.pathname)}`)
    const inside = requested === webRoot || requested.startsWith(`${webRoot}${path.sep}`)
    const file = inside ? Bun.file(requested) : undefined

    if (file && url.pathname !== "/" && await file.exists()) return new Response(file)

    return new Response(Bun.file(path.join(webRoot, "index.html")), { headers: { "content-type": "text/html" } })
  },
})

type Browser = { cdp: Cdp; origin: string; quit: () => Promise<void> }

const launchBrowser = async (origin: string): Promise<Browser> => {
  const runDirectory = await createPrivateRunDirectory("/tmp")
  const profile = path.join(runDirectory, "profile")
  await mkdir(profile, { mode: 0o700 })

  const browser = spawn(chromiumExecutable, [
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--headless=new",
    "--autoplay-policy=no-user-gesture-required", "--no-first-run", "--no-default-browser-check", "--window-size=1440,900", "about:blank",
  ], { detached: true, stdio: ["ignore", "ignore", "ignore"] })

  if (!browser.pid) throw new Error("Chromium did not start")
  const closed = new Promise<void>((resolve) => browser.once("close", () => resolve()))
  let endpoint = ""
  const deadline = Date.now() + 30_000

  while (!endpoint && Date.now() < deadline) {
    try {
      const [port, capability] = (await readFile(path.join(profile, "DevToolsActivePort"), "utf8")).trim().split(/\r?\n/)

      if (port && capability) endpoint = `ws://127.0.0.1:${port}${capability}`
    } catch { /* not written yet */ }

    if (!endpoint) await Bun.sleep(200)
  }

  if (!endpoint) throw new Error("Chromium debugging endpoint did not appear")
  const targets = z.array(z.object({ id: z.string(), type: z.string() }).passthrough()).parse(await (await fetch(endpoint.replace("ws://", "http://").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json())
  const targetId = targets.find((target) => target.type === "page")?.id

  if (!targetId) throw new Error("Chromium has no page target")
  const cdp = await cdpConnect(endpoint, targetId)
  await cdp.call("Page.addScriptToEvaluateOnNewDocument", { source: tapScript })
  await cdp.call("Page.navigate", { url: origin })

  return {
    cdp, origin,
    quit: async () => {
      await cdp.call("Browser.close").catch(() => undefined)
      cdp.close()
      await Promise.race([closed, Bun.sleep(10_000)])

      if (browser.exitCode === null && browser.signalCode === null) { browser.kill("SIGTERM"); await Promise.race([closed, Bun.sleep(5_000)]) }

      await cleanupOwnedRunDirectory(runDirectory, [])
    },
  }
}

const captureTap = async (cdp: Cdp): Promise<{ pcm: Pcm; playAt: number; firstBlockAt: number | null; onsetBlockAt: number | null; blockFrames: number }> => {
  const summary = z.object({ bytes: z.number(), rate: z.number(), playAt: z.number(), firstBlockAt: z.number().nullable(), onsetBlockAt: z.number().nullable() }).parse(await evaluate(cdp, `(()=>{
    const state=window.__tap;state.rec=false;
    const frames=state.blocks.reduce((sum,block)=>sum+block.l.length,0);
    const buffer=new Float32Array(frames*2);let offset=0;let onsetBlockAt=null;
    for(const block of state.blocks){
      let peak=0;
      for(let i=0;i<block.l.length;i++){buffer[(offset+i)*2]=block.l[i];buffer[(offset+i)*2+1]=block.r[i];peak=Math.max(peak,Math.abs(block.l[i]),Math.abs(block.r[i]))}
      if(onsetBlockAt===null&&peak>1e-3)onsetBlockAt=block.t;
      offset+=block.l.length;
    }
    window.__tapBytes=new Uint8Array(buffer.buffer);
    return {bytes:window.__tapBytes.length,rate:state.rate,playAt:state.playAt,firstBlockAt:state.blocks[0]?.t??null,onsetBlockAt};
  })()`))

  const bytes = await pullBase64Chunks(cdp, "(o,e)=>{let s='';const view=window.__tapBytes.subarray(o,e);for(let i=0;i<view.length;i++)s+=String.fromCharCode(view[i]);return btoa(s)}", summary.bytes)
  const samples = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))

  return { pcm: { sampleRate: summary.rate, channels: 2, samples }, playAt: summary.playAt, firstBlockAt: summary.firstBlockAt, onsetBlockAt: summary.onsetBlockAt, blockFrames: 128 }
}

// A "Playback unavailable" dialog is read three seconds in: a later Space key would press its OK button.
const playAndCapture = async (cdp: Cdp, seconds: number, midPlayShot?: string) => {
  await pressKey(cdp, "Home", "Home", 36)
  await evaluate(cdp, `(()=>{document.activeElement?.blur();const s=window.__tap;s.blocks=[];s.rec=true;s.playAt=performance.now();return true})()`)
  await pressKey(cdp, " ", "Space", 32)
  await Bun.sleep(3_000)
  const dialog = await playbackDialogText(cdp)

  if (midPlayShot) await screenshot(cdp, midPlayShot)
  await Bun.sleep(Math.max(0, seconds * 1000 - 3_000))

  if (dialog) await evaluate(cdp, `[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()==='OK')?.click()`)
  else await pressKey(cdp, " ", "Space", 32)
  await Bun.sleep(500)

  return { ...(await captureTap(cdp)), dialog }
}

const tapReport = (capture: Awaited<ReturnType<typeof captureTap>>) => {
  const { pcm } = capture
  const all = stats(pcm.samples)
  const onsetFrame = firstAudibleFrame(pcm)

  return {
    sampleRate: pcm.sampleRate, capturedFrames: pcm.samples.length / pcm.channels, ...all,
    startDelayMsFromSpaceKey: capture.onsetBlockAt === null ? null : round(capture.onsetBlockAt - capture.playAt, 1),
    startDelayResolutionMs: round(capture.blockFrames / pcm.sampleRate * 1000, 1),
    firstAudibleFrame: onsetFrame,
    lastAudibleFrameAfterOnsetSec: round((lastAudibleFrame(pcm) - onsetFrame) / pcm.sampleRate, 3),
  }
}

const playbackDialogText = async (cdp: Cdp) => String(await evaluate(cdp, `(()=>{const text=document.body.innerText;const at=text.indexOf('Playback unavailable');return at<0?'':text.slice(at,at+120).replace(/\\s+/g,' ')})()`))

// Least-squares gain of b onto a, and the residual left after it.
const fitGain = (a: Pcm, b: Pcm) => {
  const length = Math.min(a.samples.length, b.samples.length)
  let ab = 0
  let bb = 0

  for (let i = 0; i < length; i++) { ab += (a.samples[i] ?? 0) * (b.samples[i] ?? 0); bb += (b.samples[i] ?? 0) ** 2 }

  const gain = bb > 0 ? ab / bb : 0
  const diff = new Float32Array(length)
  const reference = new Float32Array(length)

  for (let i = 0; i < length; i++) { diff[i] = (a.samples[i] ?? 0) - gain * (b.samples[i] ?? 0); reference[i] = a.samples[i] ?? 0 }

  return { gain: round(gain, 4), residualRmsDbAfterGain: db(stats(diff).rms / Math.max(1e-12, stats(reference).rms)), residualPeakAfterGain: stats(diff).peak }
}

const restoreInBrowser = async (handoff: Handoff, origin: string) => {
  const browser = await launchBrowser(origin)
  const { cdp } = browser
  const emptyProjectId = await clickProjectDashboardNewProject(cdp)

  // The product's own .dawproject import: the hidden archive input behind File > Import .dawproject...
  const root = z.object({ root: z.object({ nodeId: z.number() }) }).parse(await cdp.call("DOM.getDocument", {}))
  const input = z.object({ nodeId: z.number() }).parse(await cdp.call("DOM.querySelector", { nodeId: root.root.nodeId, selector: "input[type=file][accept*=dawproject]" }))

  if (input.nodeId === 0) throw new Error("The archive file input is missing")
  await cdp.call("DOM.setFileInputFiles", { files: [handoff.archivePath], nodeId: input.nodeId })

  await waitFor(async () => {
    const current = new URL(String(await evaluate(cdp, "location.href"))).searchParams.get("projectId")

    return current !== null && current !== emptyProjectId
  }, 60_000, "restored project opens")

  const restoredProjectId = new URL(String(await evaluate(cdp, "location.href"))).searchParams.get("projectId")
  await waitFor(async () => (await evaluate(cdp, `document.body.innerText.includes(${JSON.stringify(leadName)})&&document.body.innerText.includes('Frozen ·')`)) === true, 60_000, "frozen track shown")
  await Bun.sleep(1_500)

  return { browser, restoredProjectId }
}

const setProjectTempo = async (cdp: Cdp, bpm: number) => {
  await evaluate(cdp, `(()=>{const label=[...document.querySelectorAll('label')].find(l=>l.textContent?.includes('BPM'));const input=label?.querySelector('input');if(!input)throw new Error('Tempo input missing');input.focus();input.select();return true})()`)
  await cdp.call("Input.insertText", { text: String(bpm) })
  await pressKey(cdp, "Enter", "Enter", 13)
  await waitFor(async () => (await evaluate(cdp, `[...document.querySelectorAll('label')].find(l=>l.textContent?.includes('BPM'))?.querySelector('input')?.value`)) === String(bpm), 10_000, "tempo input shows the new tempo")
}

// The session's output with the Lead track soloed, so the browser plays only the frozen Valhalla audio.
const soloLead = async (cdp: Cdp) => evaluate(cdp, `(()=>{const button=document.querySelector('button[aria-label="Solo track 2"]');if(!button)return false;button.click();return true})()`)

const frozenAssetWav = async (archivePath: string) => {
  const manifest = z.object({ assets: z.array(z.object({ id: z.string(), storagePath: z.string(), sourceKind: z.string().optional() }).passthrough()) }).passthrough().parse(JSON.parse(Bun.spawnSync(["unzip", "-p", archivePath, "manifest.json"]).stdout.toString()))
  const asset = manifest.assets.find((entry) => entry.sourceKind === "freeze")

  if (!asset) throw new Error("The archive has no freeze asset")
  const file = path.join(scratch, "frozen-asset.wav")
  await writeFile(file, Bun.spawnSync(["unzip", "-p", archivePath, `assets/${asset.id}/${asset.storagePath}`]).stdout, { mode: 0o600 })

  return { file, pcm: await readWav(file) }
}

const browserPhase = async (handoff: Handoff) => {
  const server = startStaticServer()
  const origin = `http://127.0.0.1:${server.port}/`
  const frozenAsset = await frozenAssetWav(handoff.archivePath)
  const newBpm = Math.round(handoff.renderedBpm * 0.9)
  const playSeconds = frozenSegmentSeconds + 2
  const sessions: Browser[] = []

  try {
    // Session 1: restore, play the frozen track (mix, then the frozen track alone), then change the tempo and play again.
    const first = await restoreInBrowser(handoff, origin)
    sessions.push(first.browser)
    const { cdp } = first.browser
    const text = await uiText(cdp)
    const desktopOnlyCount = (text.match(/Desktop only/g) ?? []).length
    await screenshot(cdp, "04-browser-restored-frozen-track.png")
    const badge = text.match(/Frozen · [\d.]+ BPM/)?.[0] ?? null
    const badgeSeen = text.match(/Frozen[^\n]*(\n[^\n]*){0,2}/)?.[0].replaceAll("\n", " ") ?? null
    await writeFile(path.join(scratch, "browser-button-labels.json"), String(await evaluate(cdp, `JSON.stringify([...document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')||b.textContent?.trim()).filter(Boolean))`)))
    await record("5b-browser-restore", desktopOnlyCount === 0 && badge !== null, { restoredProjectId: first.restoredProjectId, desktopOnlyCount, frozenBadge: badge, badgeTextSeen: badgeSeen, tracksShown: [...text.matchAll(/(Freeze Lead|Plain Pad)/g)].map((match) => match[0]) })

    const mix = await playAndCapture(cdp, playSeconds, "05-browser-playing-frozen-track.png")
    const mixReport = tapReport(mix)
    await record("5c-browser-plays-frozen-track", mixReport.peak > 0.01 && mixReport.rms > 1e-3, { mix: mixReport, note: "Both tracks: the frozen Valhalla track and the live built-in synth track (the browser renders that synth itself, so the mix is not compared to the native export)." })

    const soloed = await soloLead(cdp)
    const lead = await playAndCapture(cdp, playSeconds)
    const leadReport = tapReport(lead)
    const alignedLead: Pcm = { ...lead.pcm, samples: lead.pcm.samples.subarray(Math.max(0, leadReport.firstAudibleFrame) * 2) }
    const leadNull = nullTest(sliceSeconds(frozenAsset.pcm, 0, 8), sliceSeconds(alignedLead, 0, 8))
    const leadGain = fitGain(sliceSeconds(frozenAsset.pcm, 0, 8), sliceSeconds(alignedLead, 0, 8))
    await record("5d-browser-frozen-track-alone-vs-frozen-file", soloed === true && leadReport.peak > 0.01 && leadGain.residualRmsDbAfterGain < -60, { soloed, lead: leadReport, versusFrozenAssetFirstEightSeconds: leadNull, gainFit: leadGain, frozenAssetSha256: await sha256(frozenAsset.file), note: "Reference is the freeze asset read from the backup archive, both aligned at their first sample above 1e-3. gain is asset over capture: the session plays the asset times its inverse, the Lead track's mixer volume." })

    await soloLead(cdp)
    await setProjectTempo(cdp, newBpm)
    const stretched = await playAndCapture(cdp, stretchedCaptureSeconds(handoff.renderedBpm, newBpm), "06-browser-tempo-changed-playing.png")
    const stretchedReport = tapReport(stretched)
    const dialog = stretched.dialog
    const expectedRatio = handoff.renderedBpm / newBpm
    const expectedEndSec = expectedFrozenEndSec(handoff.renderedBpm, newBpm)
    await record("6a-browser-tempo-change-after-playing", dialog === "" && stretchedReport.peak > 0.01 && endsAtExpected(stretchedReport.lastAudibleFrameAfterOnsetSec, handoff.renderedBpm, newBpm), {
      expectedFrozenAudioEndsAtSec: round(expectedEndSec, 2),
      renderedBpm: handoff.renderedBpm, projectBpm: newBpm, expectedStretchRatio: round(expectedRatio, 4), playbackDialog: dialog || null,
      baselineStartDelayMs: mixReport.startDelayMsFromSpaceKey, stretched: stretchedReport,
      lastAudibleRatioStretchedOverBaseline: round(stretchedReport.lastAudibleFrameAfterOnsetSec / mixReport.lastAudibleFrameAfterOnsetSec, 4),
    }, ["Sequence of the brief: play at the frozen tempo, stop, change the tempo, play again, in one session."])

    // Isolation runs: fresh restored sessions that change the tempo before they have played anything, one of them after a page reload.
    const isolate = async (step: string, bpm: number, note: string, reloadFirst: boolean) => {
      const session = await restoreInBrowser(handoff, origin)
      sessions.push(session.browser)

      if (reloadFirst) await reload(session.browser.cdp)
      await setProjectTempo(session.browser.cdp, bpm)
      const capture = await playAndCapture(session.browser.cdp, stretchedCaptureSeconds(handoff.renderedBpm, bpm), step === "6b" ? "07-browser-tempo-changed-fresh-session.png" : undefined)
      const report = tapReport(capture)
      const failure = capture.dialog

      const expectedEndSec = expectedFrozenEndSec(handoff.renderedBpm, bpm)

      await record(`${step}-browser-tempo-change-${note}`, failure === "" && report.peak > 0.01 && endsAtExpected(report.lastAudibleFrameAfterOnsetSec, handoff.renderedBpm, bpm), {
        expectedFrozenAudioEndsAtSec: round(expectedEndSec, 2),
        projectBpm: bpm, expectedStretchRatio: round(handoff.renderedBpm / bpm, 4), playbackDialog: failure || null, played: report,
        startDelayMs: report.startDelayMsFromSpaceKey, startDelayMsAtRenderedTempo: mixReport.startDelayMsFromSpaceKey,
      }, [`Isolation run (${note}).`])
    }

    await isolate("6b", newBpm, "fresh-session", false)
    await isolate("6c", newBpm, "after-page-reload", true)
    await isolate("6d", Math.round(handoff.renderedBpm * 1.1), "faster-fresh-session", false)
  } catch (error) {
    const active = sessions.at(-1)

    if (active) {
      await screenshot(active.cdp, "browser-failure.png", scratch).catch(() => undefined)
      await writeFile(path.join(scratch, "browser-failure-ui.txt"), await uiText(active.cdp).catch(() => "UI text unavailable"))
    }

    throw error
  } finally {
    for (const session of sessions) await session.quit()
    server.stop(true)
  }
}

// Step 7: Bounce Track in Place on a fresh, unfrozen copy of the Valhalla track, in a second packaged-app launch.
const trackRow = (name: string) => `[...document.querySelectorAll('[data-track-name]')].find((candidate) => candidate.textContent === ${JSON.stringify(name)})?.closest('.track-row-divider')`

const openTrackMenu = async (cdp: Cdp, name: string) => {
  await waitFor(async () => (await evaluate(cdp, `Boolean(${trackRow(name)})`)) === true, 30_000, `track header ${name}`)
  await evaluate(cdp, `${trackRow(name)}.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 120, clientY: 160 }))`)
  await waitFor(async () => (await evaluate(cdp, `[...document.querySelectorAll('[role="menuitem"]')].some((item) => item.textContent?.startsWith('Bounce Track in Place'))`)) === true, 15_000, "Bounce Track in Place menu item")
}

// Kobalte selects a menu item on pointer up, not on a bare click.
const chooseBounce = (cdp: Cdp) => evaluate(cdp, `(()=>{const item=[...document.querySelectorAll('[role="menuitem"]')].find((candidate)=>candidate.textContent?.startsWith('Bounce Track in Place'));if(!item)return false;const init={bubbles:true,cancelable:true,button:0,pointerType:'mouse'};item.dispatchEvent(new PointerEvent('pointerdown',init));item.dispatchEvent(new PointerEvent('pointerup',init));item.click();return true})()`)

const trackState = (snapshot: Awaited<ReturnType<typeof snapshotOf>>, trackId: string) => {
  const track = snapshot.tracks.find((entry) => entry.id === trackId)
  const processors = snapshot.processors.filter((entry) => "trackId" in entry.target && entry.target.trackId === trackId)
  const clips = snapshot.clips.filter((clip) => clip.trackId === trackId)

  return {
    name: track?.name ?? null, kind: track?.kind ?? null, processorKinds: processors.map((entry) => entry.processor.kind),
    clips: clips.map((clip) => ({ name: clip.name, startSec: clip.startSec, duration: clip.duration, hasMidi: clip.midi !== undefined })),
  }
}

const bouncePhase = async (handoff: Handoff) => {
  const app = await launchApp()
  const { cdp, profile } = app

  try {
    const { projectId, leadId, processorId } = await createValhallaProject(app, false)
    const tailSettings = [{ parameterId: paramIds.mix, normalizedValue: 0.8 }, { parameterId: paramIds.feedback, normalizedValue: 0.85 }, { parameterId: paramIds.density, normalizedValue: 0.7 }]
    await setParameters(profile, projectId, leadId, processorId, tailSettings)
    const before = trackState(await snapshotOf(profile, projectId), leadId)
    const pcmA = await readWav(handoff.wavA)
    const wavCopy = path.join(scratch, "export-A2-live-copy.wav")
    const pcmCopy = await exportJob(profile, wavCopy, exportSeconds)
    const copyNull = nullTest(sliceSeconds(pcmA, 0, frozenSegmentSeconds), sliceSeconds(pcmCopy, 0, frozenSegmentSeconds))
    await record("7a-fresh-copy-matches-export-A", copyNull.lagZero.residualRmsDb < -60, { before, versusExportA: copyNull, note: "The fresh unfrozen project is rebuilt the same way as the frozen one (same notes, synth, Valhalla and tail settings), so its live export must match export A." })

    // Bounce through the track context menu.
    await openTrackMenu(cdp, leadName)
    await screenshot(cdp, "08-bounce-track-menu.png")
    const started = Date.now()

    if ((await chooseBounce(cdp)) !== true) throw new Error("The Bounce Track in Place menu item vanished")
    await waitFor(async () => (await evaluate(cdp, `Boolean(${trackRow(leadName + " (Bounce)")})`)) === true, 300_000, "bounced track name")
    const seconds = (Date.now() - started) / 1000
    await Bun.sleep(1_000)
    const afterSnapshot = await snapshotOf(profile, projectId)
    await dump("snapshot-after-bounce.json", afterSnapshot)
    const after = trackState(afterSnapshot, leadId)
    const rows = await freezeRecord(cdp, projectId)
    const clipsEndSec = Math.max(0, ...after.clips.map((clip) => clip.startSec + clip.duration))
    await screenshot(cdp, "09-bounced-track.png")
    await record("7b-bounce-track-in-place", after.name === `${leadName} (Bounce)` && after.processorKinds.length === 0 && after.clips.length > 0 && after.clips.every((clip) => !clip.hasMidi) && clipsEndSec >= frozenSegmentSeconds - 0.01 && rows.length === 0, {
      bounceSeconds: seconds, trackIdKept: afterSnapshot.tracks.some((track) => track.id === leadId), before, after, clipsEndSec, freezeRecordsLeft: rows.length,
    })

    // Export after Bounce against export A over the rendered range, as in step 4.
    const wavC = path.join(scratch, "export-C-bounced.wav")

    try {
      const pcmC = await exportJob(profile, wavC, exportSeconds)
      const inRange = nullTest(sliceSeconds(pcmA, 0, frozenSegmentSeconds), sliceSeconds(pcmC, 0, frozenSegmentSeconds))
      const pastA = stats(sliceSeconds(pcmA, frozenSegmentSeconds, exportSeconds).samples)
      const pastC = stats(sliceSeconds(pcmC, frozenSegmentSeconds, exportSeconds).samples)

      await record("7c-export-after-bounce-null-test", inRange.lagZero.residualRmsDb < -60 && pastC.rms < pastA.rms / 10, {
        file: "export-C-bounced.wav (kept locally)", sha256: await sha256(wavC), nullWindowSeconds: [0, frozenSegmentSeconds], inRange, pastRangeA: pastA, pastRangeC: pastC,
      }, ["Same criteria as step 4: bit-level null over the rendered range; past it the live render keeps ringing and the bounced audio ends."])
    } catch (error) {
      await record("7c-export-after-bounce-null-test", false, { error: error instanceof Error ? error.message : String(error) })
    }

    // Undo: Cmd+Z on the page, the device and the MIDI clip come back.
    await Bun.sleep(500)
    await pressKey(cdp, "z", "KeyZ", 90, modifier.meta)
    let undone = false

    try {
      await waitFor(async () => trackState(await snapshotOf(profile, projectId), leadId).processorKinds.includes("external-vst3"), 15_000, "undo of Bounce")
      undone = true
    } catch {
      await pressKey(cdp, "z", "KeyZ", 90, modifier.ctrl)
      await waitFor(async () => trackState(await snapshotOf(profile, projectId), leadId).processorKinds.includes("external-vst3"), 15_000, "undo of Bounce (ctrl)")
      undone = true
    }

    await Bun.sleep(1_000)
    const restored = trackState(await snapshotOf(profile, projectId), leadId)
    await screenshot(cdp, "10-bounce-undone.png")
    await record("7d-undo-restores-device", undone && restored.name === leadName && restored.processorKinds.includes("external-vst3") && restored.clips.some((clip) => clip.hasMidi), { restored, before })
  } catch (error) {
    await screenshot(cdp, "bounce-failure.png", scratch).catch(() => undefined)
    await writeFile(path.join(scratch, "bounce-failure-ui.txt"), await uiText(cdp).catch(() => "UI text unavailable"))
    throw error
  } finally {
    await app.quit()
  }
}

const main = async () => {
  await mkdir(reportDirectory, { recursive: true })
  await mkdir(scratch, { recursive: true, mode: 0o700 })
  logPath = path.join(scratch, "harness.log")
  results.build = await buildIdentity()
  await log(`run ${runId}; scratch ${scratch}`)

  // DAW_FREEZE_BOUNCE_ONLY (a path to an export A) runs step 7 alone.
  if (process.env.DAW_FREEZE_BOUNCE_ONLY) {
    await bouncePhase({ archivePath: "", wavA: process.env.DAW_FREEZE_BOUNCE_ONLY, wavB: "", renderedBpm: 120 })

    return
  }

  // DAW_FREEZE_ARCHIVE and DAW_FREEZE_B_WAV rerun the browser phase alone on the files of an earlier desktop phase.
  const handoff = process.env.DAW_FREEZE_ARCHIVE
    ? { archivePath: process.env.DAW_FREEZE_ARCHIVE, wavA: z.string().parse(process.env.DAW_FREEZE_A_WAV), wavB: z.string().parse(process.env.DAW_FREEZE_B_WAV), renderedBpm: 120 }
    : await desktopPhase()

  if (!handoff || stopAfter) return
  await browserPhase(handoff)
  await bouncePhase(handoff)
  const failed = results.steps.filter((step) => !step.pass)
  await writeEvidence(failed.length === 0 ? "PASS" : `FAIL (${failed.map((step) => step.step).join(", ")})`)
}

await main().catch(async (error) => {
  const message = error instanceof Error ? error.message : String(error)
  await log(`FAILED: ${message}`)
  await record("campaign", false, { error: message })
  await writeEvidence("FAILED")
  process.exitCode = 1
})
