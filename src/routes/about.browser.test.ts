import { expect, test } from 'bun:test'
import { mkdir } from 'node:fs/promises'
import { build } from 'vite'
import solidPlugin from '@solidjs/vite-plugin'
import { productName } from '../../apps/desktop/product'
import { agentBrowser } from '~/test-support/agent-browser'

const repositoryRoot = new URL('../../', import.meta.url).pathname
const evidenceDirectory = `/tmp/daw-about-${crypto.randomUUID()}`
const fixtureId = 'virtual:about-fixture'

const buildFixture = async () => {
  const source = `
import { render } from '@solidjs/web'
import { Route } from '~/routes/about'

let dispose
window.aboutFixture = {
  mount: (appVersion) => {
    dispose?.()
    document.body.replaceChildren()
    if (appVersion === undefined) delete window.dawDesktop
    else window.dawDesktop = { appVersion }
    const host = document.createElement('div')
    document.body.append(host)
    dispose = render(() => Route.options.component(), host)
  },
  title: () => Route.options.head().meta[0].title,
}
`

  const result = await build({
    root: repositoryRoot,
    configFile: false,
    logLevel: 'silent',
    plugins: [
      solidPlugin(),
      {
        name: 'about-fixture',
        enforce: 'pre',
        resolveId: (id) => {
          if (id.endsWith(fixtureId)) return `\0${fixtureId}.ts`

          if (id === '@tanstack/solid-router') return '\0stub:router.ts'

          if (id.endsWith('lib/session')) return '\0stub:session.ts'

          return undefined
        },
        load: (id) => {
          if (id === `\0${fixtureId}.ts`) return source

          if (id === '\0stub:router.ts') return `export const createFileRoute = () => (options) => ({ options, useSearch: () => () => ({}) })
            export const Link = (props) => props.children`

          if (id === '\0stub:session.ts') return `export const useSessionQuery = () => ({ data: null })`

          return undefined
        },
      },
    ],
    resolve: { alias: { '~': `${repositoryRoot}src` } },
    build: { write: false, minify: false, lib: { entry: fixtureId, formats: ['iife'], name: 'aboutFixture' } },
  })

  const output = Array.isArray(result) ? result[0] : result

  if (!output || !('output' in output)) throw new Error('Expected one about page bundle.')

  return `<!doctype html><body><script>${output.output[0].code}</script>`
}

test('the about page shows the app version in the desktop app only and names the product from product.ts', async () => {
  const directory = `${evidenceDirectory}/about`
  await mkdir(directory, { recursive: true })
  await Bun.write(`${directory}/index.html`, await buildFixture())
  const run = agentBrowser(`about-${crypto.randomUUID()}`)
  const showsVersion = async () => JSON.parse(await run('eval', `/Version 1\\.2\\.3/.test(document.body.innerText)`))

  await run('open', `file://${directory}/index.html`)

  try {
    await run('eval', `aboutFixture.mount('1.2.3')`)
    expect(await showsVersion()).toBe(true)
    await run('eval', `aboutFixture.mount()`)
    expect(await showsVersion()).toBe(false)
    expect(JSON.parse(await run('eval', `aboutFixture.title()`))).toStartWith(`${productName} | `)
  } finally {
    await run('close').catch(() => '')
  }
})
