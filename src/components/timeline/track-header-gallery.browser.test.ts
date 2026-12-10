import { expect, test } from 'bun:test'
import { runBrowserFixture } from '~/test-support/browser-fixture-test-support'

// Writes one PNG per section into TRACK_HEADER_GALLERY_DIR (set it to keep the images; default is /tmp).
const directory = process.env.TRACK_HEADER_GALLERY_DIR ?? '/tmp/track-header-gallery'

const sections = ['light', 'dark'].flatMap((theme) => ['mixer', 'nomixer'].flatMap((mixer) => ['336', '480'].map((width) => `${theme}-${mixer}-${width}`)))

test('the track header gallery renders every section', async () => {
  const results = await runBrowserFixture(new URL('./track-header-gallery.browser-runtime.tsx', import.meta.url), {
    styled: true,
    viewport: { width: 700, height: 1800 },
    shots: { selector: '#host', directory, sections: [...sections, 'light-mixer-336-mastercollapsed', 'dark-mixer-336-mastercollapsed'] },
  })

  expect(results).toEqual({ 'gallery-mounts': true })
}, 300_000)
