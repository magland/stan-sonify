import { SonificationEngine } from './engine'

// One engine (and so one AudioContext) for the page, shared by everything that plays:
// the Listen panel, and the gallery's chain buttons. Starting playback in one stops the
// other.
export const engine = new SonificationEngine()

// Development builds expose the engine for inspection from the browser console.
if (import.meta.env.DEV) (window as unknown as { __sonify: SonificationEngine }).__sonify = engine
