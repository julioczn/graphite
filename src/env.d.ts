/// <reference types="vite/client" />
import type { GraphiteBridge } from '../shared/bridge.mts'

declare global {
  interface Window {
    /** The preload bridge (electron/preload.cts). */
    graphite: GraphiteBridge
  }
}

export {}
