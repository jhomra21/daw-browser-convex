import { mock } from 'bun:test'
import * as convexBrowser from 'convex/browser'

// ~/lib/convex builds its ConvexClient when it loads, and the undo executors import it at the top, so any test that loads them opens a
// websocket to VITE_CONVEX_URL. A deployment that refuses the socket throws from its callback into whichever test is running.
// Cloud behavior is tested on convex-test, so the client here never connects: queries and mutations throw unless a test replaces them.
class OfflineConvexClient extends convexBrowser.ConvexClient {
  constructor(address: string, options: convexBrowser.ConvexClientOptions = {}) {
    super(address, { ...options, disabled: true })
  }
}

mock.module('convex/browser', () => ({ ...convexBrowser, ConvexClient: OfflineConvexClient }))
