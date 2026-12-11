/** Read only the page query. Hash routes can contain their own question mark. */
export function mockQueryParams(searchOrUrl = (typeof window !== 'undefined' ? window.location.search : globalThis.location?.search) ?? ''): URLSearchParams {
  const page = searchOrUrl.split('#', 1)[0]
  const start = page.indexOf('?')
  const query = start < 0 && /^(?:[a-z][\w+.-]*:|\/)/i.test(page) ? '' : page.slice(start + 1)
  return new URLSearchParams(query)
}

export function isMockRequested(search?: string): boolean {
  return mockQueryParams(search).get('mode') === 'mock'
}
export { isMockRequested as isMockModeEnabled }
