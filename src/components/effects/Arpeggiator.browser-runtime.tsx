import { createDefaultArpeggiatorParams } from '@daw-browser/shared'
import Arpeggiator from '~/components/effects/Arpeggiator'
import { mountModulationPanel, publishScenarios } from '~/test-support/modulation-panel-fixture'

const run = async () => {
  Object.assign(window, { __showFixtureSection: (section: string) => Object.assign(window, { __browserFixtureShown: section }) })

  const panel = await mountModulationPanel(createDefaultArpeggiatorParams(), 420, (state) => (
    <div id="arp-host" class="w-full">
      <Arpeggiator params={state.params()} onChange={state.onChange} onToggleEnabled={() => {}} onReset={() => {}} />
    </div>
  ))

  publishScenarios({
    'style chooser is visible': panel.host.querySelector('[aria-label="Arpeggiator style"]') !== null,
    'rate selector is visible': panel.host.querySelector('[aria-label="Arpeggiator rate"]') !== null,
    'distance and steps are exposed': panel.sliderNames().includes('Distance') && panel.sliderNames().includes('Steps'),
  })
}

void run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error) }) })
