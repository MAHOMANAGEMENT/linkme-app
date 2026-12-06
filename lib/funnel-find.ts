// Turning a pasted funnel link into the keys link pages are stored under.

/**
 * `https://www.Example.com/Page/?x=1#y` → `example.com/page`. A bare slug
 * (`mypage`) stays a bare slug. Empty when nothing usable was pasted.
 */
export function normalizePageUrl(input: string): string {
  let s = (input || '').trim().toLowerCase()
  if (!s) return ''
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '')
  s = s.split(/[?#]/)[0].replace(/\/+$/g, '').replace(/^\/+/, '')
  if (!/^[a-z0-9._~\-/%]+$/.test(s)) return ''
  return s.length > 300 ? '' : s
}

/**
 * Where to look for a normalised address:
 *  - link-hub stores `domain/path` (or the bare domain for a root page);
 *  - SLT stores the slug only, whatever domain the page is served on — its
 *    pages run on slt.bio and on other domains of the tool (clickylo.co …),
 *    and the API does not say which. So the last path segment of ANY address
 *    is also tried as an SLT slug; an address on slt.bio itself is never a
 *    link-hub page.
 */
export function pageLookupKeys(normalized: string): { linkhub: string[]; slt: string | null } {
  const parts = normalized.split('/').filter(Boolean)
  if (parts.length === 0) return { linkhub: [], slt: null }
  const host = parts[0]
  const last = parts[parts.length - 1]
  const hasHost = host.includes('.')
  if (!hasHost) return { linkhub: [], slt: parts.length === 1 ? last : null }
  const isSlt = host === 'slt.bio' || host.endsWith('.slt.bio')
  return {
    linkhub: isSlt ? [] : [normalized],
    slt: parts.length > 1 ? last : null,
  }
}
