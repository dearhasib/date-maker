import { useEffect, useState } from 'react'

const TOTAL_BUDGET_MS = 4500
const ATTEMPT_TIMEOUT_MS = 2200
const MAX_SHORT_URL_LENGTH = 200
const ALLOWED_SHORT_HOSTS = new Set([
  'is.gd',
  'da.gd',
  'tinyurl.com',
  'www.tinyurl.com',
])

interface ShortenerService {
  endpoint: (url: string) => string
  parse: (body: string) => string
}

const shortCache = new Map<string, string>()
const inFlight = new Map<string, Promise<string>>()

function cleanShortUrl(value: string): string {
  const candidate = value.trim()
  if (
    !candidate ||
    candidate.length > MAX_SHORT_URL_LENGTH ||
    /[\s<>"']/.test(candidate)
  ) {
    return ''
  }

  try {
    const parsed = new URL(candidate)
    const hostname = parsed.hostname.toLowerCase()
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      parsed.pathname.length < 2 ||
      !ALLOWED_SHORT_HOSTS.has(hostname)
    ) {
      return ''
    }
    return parsed.toString()
  } catch {
    return ''
  }
}

function parseIsGd(body: string): string {
  try {
    const data = JSON.parse(body) as {
      shorturl?: unknown
      errorcode?: unknown
    }
    if (data.errorcode) return ''
    return typeof data.shorturl === 'string' ? data.shorturl : ''
  } catch {
    return ''
  }
}

const SHORTENER_SERVICES: ShortenerService[] = [
  {
    endpoint: (url) =>
      `https://is.gd/create.php?format=json&url=${encodeURIComponent(url)}`,
    parse: parseIsGd,
  },
  {
    endpoint: (url) =>
      `https://da.gd/s?url=${encodeURIComponent(url)}`,
    parse: (body) => body.trim(),
  },
  {
    endpoint: (url) =>
      `https://tinyurl.com/api-create.php?url=${encodeURIComponent(url)}`,
    parse: (body) => body.trim(),
  },
]

async function attemptShortener(
  service: ShortenerService,
  target: string,
  timeoutMs: number,
): Promise<string> {
  const controller = new AbortController()
  const timer = globalThis.setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(service.endpoint(target), {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
      },
      signal: controller.signal,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
    })

    if (!response.ok) return ''

    const candidate = cleanShortUrl(service.parse(await response.text()))
    return candidate && candidate.length < target.length ? candidate : ''
  } catch {
    return ''
  } finally {
    globalThis.clearTimeout(timer)
  }
}

async function performShorten(target: string): Promise<string> {
  const deadline = Date.now() + TOTAL_BUDGET_MS

  for (const service of SHORTENER_SERVICES) {
    const remaining = deadline - Date.now()
    if (remaining < 250) break

    const shortUrl = await attemptShortener(
      service,
      target,
      Math.min(remaining, ATTEMPT_TIMEOUT_MS),
    )
    if (shortUrl) {
      shortCache.set(target, shortUrl)
      return shortUrl
    }
  }

  return target
}

/**
 * Attempts to turn a compact share URL into a tiny public redirect. The caller
 * always receives a usable URL: if every shortener is blocked, offline, slow,
 * returns an error, or returns an unexpected host, the compact URL comes back.
 */
export function shortenShareUrl(url: string): Promise<string> {
  const target = url.trim()
  if (!target || typeof fetch !== 'function') {
    return Promise.resolve(url)
  }

  const cached = shortCache.get(target)
  if (cached) return Promise.resolve(cached)

  const pending = inFlight.get(target)
  if (pending) return pending

  const request = performShorten(target)
    .catch(() => target)
    .finally(() => {
      inFlight.delete(target)
    })
  inFlight.set(target, request)
  return request
}

export interface ShortLinkState {
  url: string
  pending: boolean
  shortened: boolean
}

/**
 * Resolves a generated link to its shortened form. There is deliberately no
 * localStorage or cookie caching: shortener services only see the link during
 * this generation attempt.
 */
export function useShortLink(target: string | null): ShortLinkState | null {
  const [resolved, setResolved] = useState<{
    target: string
    url: string
    pending: boolean
    shortened: boolean
  } | null>(null)

  useEffect(() => {
    if (!target) {
      setResolved(null)
      return
    }

    let active = true
    setResolved({
      target,
      url: target,
      pending: true,
      shortened: false,
    })

    void shortenShareUrl(target)
      .then((url) => {
        if (!active) return
        setResolved({
          target,
          url,
          pending: false,
          shortened: url !== target,
        })
      })
      .catch(() => {
        if (!active) return
        setResolved({
          target,
          url: target,
          pending: false,
          shortened: false,
        })
      })

    return () => {
      active = false
    }
  }, [target])

  if (!target) return null
  if (resolved && resolved.target === target) return resolved

  return { url: target, pending: true, shortened: false }
}
