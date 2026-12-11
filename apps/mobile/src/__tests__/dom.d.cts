/** Types for the CommonJS jsdom bootstrap (`dom.cjs`). Imported first by every Mira test. */
export interface InstalledDom {
  window: Window & typeof globalThis
  document: Document
}

/** Idempotent: installs jsdom globals on `globalThis` once and returns them. */
export declare function installDom(): InstalledDom
