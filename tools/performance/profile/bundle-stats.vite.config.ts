// Usage: bunx vite build --config tools/performance/profile/bundle-stats.vite.config.ts --outDir dist/client
import base from '../../../vite.config'
import { writeFileSync } from 'node:fs'

const statsPlugin = {
  name: 'bundle-module-stats',
  generateBundle(_o: unknown, bundle: Record<string, any>) {
    const out = Object.values(bundle).filter((c) => c.type === 'chunk').map((c) => ({
      file: c.fileName, isEntry: c.isEntry, size: c.code.length,
      imports: c.imports, dynamicImports: c.dynamicImports,
      modules: Object.entries(c.modules).map(([id, m]: [string, any]) => ({ id, size: m.renderedLength })),
    }))
    writeFileSync('/tmp/perf-profile/bundle-modules.json', JSON.stringify(out))
  },
}

export default { ...base, build: { ...base.build, sourcemap: 'hidden' }, plugins: [...(base.plugins as any[]), statsPlugin] }
