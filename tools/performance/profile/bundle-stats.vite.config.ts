// Usage: bunx vite build --config tools/performance/profile/bundle-stats.vite.config.ts --outDir dist/client
import base from '../../../vite.config'
import { writeFileSync } from 'node:fs'
import type { Plugin } from 'vite'

const statsPlugin: Plugin = {
  name: 'bundle-module-stats',
  generateBundle(_options, bundle) {
    const out = Object.values(bundle).flatMap((c) => c.type === 'chunk' ? [c] : []).map((c) => ({
      file: c.fileName, isEntry: c.isEntry, size: c.code.length,
      imports: c.imports, dynamicImports: c.dynamicImports,
      modules: Object.entries(c.modules).map(([id, m]) => ({ id, size: m.renderedLength })),
    }))

    writeFileSync('/tmp/perf-profile/bundle-modules.json', JSON.stringify(out))
  },
}

export default { ...base, build: { ...base.build, sourcemap: 'hidden' }, plugins: [...(base.plugins ?? []), statsPlugin] }
