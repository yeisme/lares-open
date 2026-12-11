'use strict'
/**
 * jsdom bootstrap for `bun test` component tests.
 *
 * Bun's test runner has no built-in DOM and the web vitest config only picks up
 * `tests/unit/**`. Bun also evaluates every CommonJS module of a test's static graph
 * (react-dom, @testing-library/dom, ...) before any ESM body, so the DOM must be
 * installed from CommonJS: this file is the first import of every Mira test.
 * `dom.d.cts` beside it provides the TypeScript declaration.
 */
let installed

function installDom() {
  if (installed) return installed
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  })
  const win = dom.window
  const host = globalThis

  win.ResizeObserver = class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  win.matchMedia = (query) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() {
      return false
    },
  })
  win.scrollTo = () => {}
  // jsdom has no canvas: answer null instead of logging "not implemented" for every frame.
  win.HTMLCanvasElement.prototype.getContext = () => null

  // Bun ships its own Event / CustomEvent from another realm: an instance created with them
  // is not a jsdom Event, so document.dispatchEvent() rejects it (Radix layers use both).
  for (const key of ['Event', 'CustomEvent']) {
    try {
      host[key] = win[key]
    } catch {
      // keep the host value if it is read-only
    }
  }
  for (const key of Object.getOwnPropertyNames(win)) {
    if (key in host) continue
    try {
      host[key] = win[key]
    } catch {
      // Read-only host globals (for example `navigator`) keep their Bun value.
    }
  }
  host.window = win
  host.document = win.document
  installed = { window: win, document: win.document }
  return installed
}

installDom()

module.exports = { installDom }
