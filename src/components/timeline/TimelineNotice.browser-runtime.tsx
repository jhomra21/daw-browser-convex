import '~/index.css'
import { render } from '@solidjs/web'
import { createTimelineNotice, TimelineNotice } from '~/components/timeline/TimelineNotice'

const notice = createTimelineNotice({ durationMs: 400 })
const host = document.createElement('div')

document.body.append(host)

render(() => <TimelineNotice message={notice.message} />, host)


const region = () => document.querySelector('[role="status"]')

const until = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 100 && !condition(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 20))

  return condition()
}

const run = async () => {
const results: Record<string, boolean> = {}

// The live region exists before any message, so a screen reader hears the first one.
results['region is mounted empty and polite'] = region()?.getAttribute('aria-live') === 'polite' && region()?.textContent === ''

notice.show('Undone. Left as is because someone else changed it: clip position.')
results['announces the message'] = await until(() => region()?.textContent === 'Undone. Left as is because someone else changed it: clip position.')

notice.show('Second message')
results['shows only the latest message'] = await until(() => region()?.textContent === 'Second message')
results['disappears after the duration'] = await until(() => region()?.textContent === '')

Reflect.set(window, '__browserFixtureResults', results)
}

void run().catch((error) => { Reflect.set(window, '__browserFixtureError', String(error)) })
