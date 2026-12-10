import { createSignal } from 'solid-js'
import { render } from '@solidjs/web'
import {
  createDefaultCompressorParams,
  createDefaultLimiterParams,
  createDefaultReverbParams,
  createDefaultUtilityParams,
} from '@daw-browser/shared'

import '~/index.css'
import Compressor from '~/components/effects/Compressor'
import Limiter from '~/components/effects/Limiter'
import Reverb from '~/components/effects/Reverb'
import Utility from '~/components/effects/Utility'

const [compressor, setCompressor] = createSignal(createDefaultCompressorParams())
const [limiter, setLimiter] = createSignal(createDefaultLimiterParams())
const [reverb, setReverb] = createSignal(createDefaultReverbParams())
const [utility, setUtility] = createSignal(createDefaultUtilityParams())
const host = document.createElement('div')

host.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;width:1600px'

document.body.append(host)

render(() => (
  <>
    <Compressor params={compressor()} onChange={(updates) => setCompressor((previous) => ({ ...previous, ...updates }))} />
    <Limiter params={limiter()} effectInstanceId="limiter-1" onChange={(updates) => setLimiter((previous) => ({ ...previous, ...updates }))} onToggleEnabled={() => {}} onReset={() => {}} />
    <Utility params={utility()} onChange={(updates) => setUtility((previous) => ({ ...previous, ...updates }))} onToggleEnabled={() => {}} onReset={() => {}} />
    <Reverb params={reverb()} onChange={(updates) => setReverb((previous) => ({ ...previous, ...updates }))} />
  </>
), host)

Object.defineProperty(window, '__typedKnobParams', {
  value: () => ({ makeupDb: compressor().makeupDb, ratio: compressor().ratio, gainDb: limiter().gainDb, width: utility().width, preDelayMs: reverb().preDelayMs }),
})

Object.defineProperty(window, '__browserFixtureReady', { value: true })
