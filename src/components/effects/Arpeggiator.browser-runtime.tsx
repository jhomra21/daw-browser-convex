import { createDefaultArpeggiatorParams } from '@daw-browser/shared'
import Arpeggiator from '~/components/effects/Arpeggiator'
import { mountModulationPanel, publishScenarios } from '~/test-support/modulation-panel-fixture'

const run = async () => {
  Object.assign(window, { __showFixtureSection: (section: string) => {
    if (section === 'velocity-beat') {
      const velocity = document.querySelector<HTMLInputElement>('#arp-host input[type="checkbox"]')
      const retrigger = document.querySelector<HTMLSelectElement>('#arp-host select:not([aria-label])')

      if (velocity) {
        velocity.checked = true
        velocity.dispatchEvent(new Event('change', { bubbles: true }))
      }

      if (retrigger) {
        retrigger.value = 'beat'
        retrigger.dispatchEvent(new Event('change', { bubbles: true }))
      }
    }

    Object.assign(window, { __browserFixtureShown: section })
  } })

  const panel = await mountModulationPanel(createDefaultArpeggiatorParams(), 420, (state) => (
    <div id="arp-host" class="w-full">
      <Arpeggiator params={state.params()} onChange={state.onChange} onToggleEnabled={() => {}} onReset={() => {}} />
    </div>
  ))

  panel.host.style.height = '520px'

  publishScenarios({
    'style chooser is visible': panel.host.querySelector('[aria-label="Arpeggiator style"]') !== null,
    'style navigation is accessibly named': panel.host.querySelector('[aria-label="Previous style"]') !== null && panel.host.querySelector('[aria-label="Next style"]') !== null,
    'rate selector is visible': panel.host.querySelector('[aria-label="Arpeggiator rate"]') !== null,
    'distance and steps are exposed': panel.sliderNames().includes('Distance') && panel.sliderNames().includes('Steps'),
    'interval is hidden unless retrigger is Beat': panel.sliderNames().includes('Interval') === false,
    'velocity controls are hidden unless Velocity is on': panel.sliderNames().includes('Decay') === false && panel.sliderNames().includes('Target') === false,
  })
}

void run().catch((error) => { Object.assign(window, { __browserFixtureError: String(error) }) })
