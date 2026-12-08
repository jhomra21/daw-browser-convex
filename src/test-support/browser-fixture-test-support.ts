import { mkdir, rm } from 'node:fs/promises'
import { build } from 'vite'
import solidPlugin from '@solidjs/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { z } from 'zod'
import { agentBrowser } from '~/test-support/agent-browser'

// Bundles a browser-runtime fixture, opens it in an isolated Chromium session and returns the scenario results the
// fixture publishes as window.__browserFixtureResults (or fails with the error it published). A fixture that checks layout
// passes `styled` and imports ~/index.css, so its classes resolve to the app's real Tailwind rules.
export const runBrowserFixture = async (runtime: URL, options: FixtureOptions = {}) =>
  (await runFixture(runtime, options)).results

type FixtureOptions = {
  screenshot?: string
  interact?: (browser: (...args: string[]) => Promise<string>) => Promise<void>
  // Element screenshots taken once the results are published: output path -> CSS selector of the element to capture.
  screenshots?: Record<string, string>
  // A wider or taller page than the browser's default, for a fixture whose panels are wider than it.
  viewport?: { width: number; height: number }
  styled?: boolean
  // Serves the page over http with the app's `public/` files at their product paths (the AudioWorklet and the WASM core load from
  // there; the export Worker too) and lets the context start without a gesture. The fixture may also publish window.__browserFixtureData.
  served?: boolean
  // After the results are published, shows each named section through window.__showFixtureSection (which sets window.__browserFixtureShown
  // to the name once it is on screen) and saves a PNG of the element matching `selector` as `<directory>/<name>.png`.
  shots?: { selector: string; directory: string; sections: readonly string[] }
}

// A fixture that needs the worklet and the WASM core, and publishes measurements beside its pass/fail results.
export const runServedBrowserFixture = (runtime: URL, options: Pick<FixtureOptions, 'styled' | 'shots' | 'viewport' | 'screenshot' | 'screenshots' | 'interact'> = {}) => runFixture(runtime, { ...options, served: true })

const runFixture = async (runtime: URL, options: FixtureOptions) => {
  const directory = `/tmp/daw-fixture-${crypto.randomUUID()}`
  const session = `daw-fixture-${crypto.randomUUID()}`

  const browser = agentBrowser(session, options.served
    ? { env: { AGENT_BROWSER_ARGS: '--autoplay-policy=no-user-gesture-required', AGENT_BROWSER_DEFAULT_TIMEOUT: '170000' }, timeoutMs: 180_000 }
    : {})

  let server: ReturnType<typeof Bun.serve> | undefined

  await mkdir(directory, { recursive: true })

  try {
    const repositoryRoot = new URL('../../', import.meta.url).pathname

    const result = await build({
      root: repositoryRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: [
        {
          // Fixtures are local-only: keep the cloud client disconnected.
          name: 'disconnected-cloud-client',
          enforce: 'pre',
          load: (id) => id === `${repositoryRoot}src/lib/convex.ts`
            ? `export { api as convexApi } from ${JSON.stringify(`${repositoryRoot}convex/_generated/api.js`)};
               export const convexClient = { mutation: async () => { throw new Error('Cloud mutation in a local fixture') }, query: async () => undefined };
               import { getFunctionName } from 'convex/server';
               // A fixture may publish window.__convexFixture, query name -> (args) => the stored result, to open a cloud project.
               export const useConvexQuery = (query, args) => ({ get data() { const current = args(); return current == null ? undefined : window.__convexFixture?.[getFunctionName(query)]?.(current) }, status: 'success', isPending: false, isLoading: false, isError: false, refetch: async () => ({ data: undefined }) });`
            : undefined,
        },
        solidPlugin(),
        ...(options.styled ? [tailwindcss()] : []),
      ],
      define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.VITE_CONVEX_URL': '"https://fixture.convex.cloud"' },
      resolve: { alias: { '~': `${repositoryRoot}src` } },
      build: { write: false, minify: false, lib: { entry: runtime.pathname, formats: ['iife'], name: 'browserFixture' } },
    })

    const output = Array.isArray(result) ? result[0] : result

    if (!output || !('output' in output)) throw new Error('Expected a single fixture bundle.')
    const bundle = output.output.find((chunk) => chunk.type === 'chunk')?.code

    if (!bundle) throw new Error('The fixture bundle is empty.')
    const styles = output.output.flatMap((asset) => asset.type === 'asset' && asset.fileName.endsWith('.css') ? [String(asset.source)] : [])

    const page = `<!doctype html><meta charset="utf-8"><style>${styles.join('\n')}</style><body><script>window.addEventListener('error',event=>{window.__browserFixtureError=event.message});window.addEventListener('unhandledrejection',event=>{window.__browserFixtureError=String(event.reason)})</script><script>${bundle}</script>`

    if (options.served) {
      server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: (request) => {
        const path = new URL(request.url).pathname

        if (path === '/') return new Response(page, { headers: { 'content-type': 'text/html' } })

        if (path.startsWith('/audio-worklets/') || path.startsWith('/audio-workers/') || path.startsWith('/audio-core/')) return new Response(Bun.file(`${repositoryRoot}public${path}`))

        return new Response('not found', { status: 404 })
      } })
      await browser('open', `http://127.0.0.1:${server.port}/`)
    } else {
      await Bun.write(`${directory}/index.html`, page)
      await browser('open', `file://${directory}/index.html`)
    }

    if (options.viewport) await browser('set', 'viewport', String(options.viewport.width), String(options.viewport.height))
    await browser('wait', '--fn', options.interact
      ? '!!window.__browserFixtureReady || !!window.__browserFixtureError'
      : '!!window.__browserFixtureResults || !!window.__browserFixtureError')

    await options.interact?.(browser)

    if (options.screenshot) await browser('screenshot', options.screenshot)

    const published = JSON.parse(JSON.parse(await browser(
      'eval',
      'JSON.stringify({ results: window.__browserFixtureResults ?? null, data: window.__browserFixtureData ?? null, error: window.__browserFixtureError ?? null })',
    )))

    const { results, data, error } = z.object({
      results: z.record(z.string(), z.boolean()).nullable(),
      data: z.json().nullable(),
      error: z.string().nullable(),
    }).parse(published)

    if (error !== null || results === null) throw new Error(error ?? 'The fixture published no results.')

    if (options.shots) {
      await mkdir(options.shots.directory, { recursive: true })

      for (const section of options.shots.sections) {
        await browser('eval', `void window.__showFixtureSection(${JSON.stringify(section)})`)
        await browser('wait', '--fn', `window.__browserFixtureShown === ${JSON.stringify(section)}`)
        await browser('screenshot', options.shots.selector, `${options.shots.directory}/${section}.png`)
      }
    }

    for (const [path, selector] of Object.entries(options.screenshots ?? {})) await browser('screenshot', selector, path)

    return { results, data }
  } finally {
    await server?.stop(true)
    await browser('close').catch(() => undefined)
    await rm(directory, { recursive: true, force: true })
  }
}
