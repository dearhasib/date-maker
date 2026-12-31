import {
  isValidDateString,
  isValidTimeString,
  type PlanSelection,
} from './date'
import { isPlanId } from './plans'

export interface SharedState {
  isReply: boolean
  from: string
  to: string
  whatsapp: string
  email: string
  notificationKey: string
  selection: PlanSelection | null
}

export interface ProposalLinkOptions {
  from: string
  to: string
  whatsapp?: string
  whatsappCountryCode?: string
  email?: string
  notificationKey?: string
}

const COMPACT_VERSION = '1'
const COMPACT_PROPOSAL = 'p'
const COMPACT_REPLY = 'r'
const FIELD_SEPARATOR = '\u001F'
const MAX_COMPACT_LENGTH = 4096

/** Title shown above every shared link instead of a shortener's generic card. */
export const SHARE_TITLE = 'lets play a game'

export function buildShareMessage(url: string): string {
  return `${SHARE_TITLE}\n${url}`
}

function cleanName(value: string | null): string {
  const normalized = (value ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  // Slice by Unicode code point rather than UTF-16 unit so an emoji in a name
  // is never cut in half. Drop dangling joiners left by a truncated sequence.
  return Array.from(normalized)
    .slice(0, 40)
    .join('')
    .replace(/[\u200D\uFE0F]+$/u, '')
}

const E164_DIGITS = /^[1-9]\d{7,14}$/
const BANGLADESH_LOCAL_MOBILE = /^01\d{9}$/

function phoneDigits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

/**
 * Build a full E.164 digit-only WhatsApp number from user input plus the
 * selected country's dial code. Spaces, dashes, parentheses and plus signs are
 * ignored, a local leading 0 is dropped, and a number that already starts with
 * the selected dial code is kept instead of duplicating it.
 */
export function normalizeWhatsAppNumber(
  value: string | null | undefined,
  dialCode: string | null | undefined,
): string {
  const dial = phoneDigits(dialCode)
  if (!/^[1-9]\d{0,2}$/.test(dial)) return ''

  let digits = phoneDigits(value)
  if (!digits) return ''

  if (!digits.startsWith(dial)) {
    digits = digits.replace(/^0+/, '')
    if (!digits) return ''
    digits = `${dial}${digits}`
  }

  return E164_DIGITS.test(digits) ? digits : ''
}

/**
 * Validate a stored WhatsApp number for invite links and wa.me. Older links
 * could contain a raw 11-digit Bangladeshi local number starting with 01;
 * recover those by adding the 88 international prefix.
 */
export function cleanWhatsAppNumber(
  value: string | null | undefined,
): string {
  let digits = phoneDigits(value)
  if (BANGLADESH_LOCAL_MOBILE.test(digits)) {
    digits = `88${digits}`
  }
  return E164_DIGITS.test(digits) ? digits : ''
}

/** Web3Forms access keys are short, URL-safe identifiers. */
export function cleanNotificationKey(
  value: string | null | undefined,
): string {
  const key = (value ?? '').trim()
  return /^[A-Za-z0-9_-]{8,100}$/.test(key) ? key : ''
}

/** Keep only a syntactically valid address that is safe to put in a URL. */
export function cleanEmailAddress(
  value: string | null | undefined,
): string {
  const email = (value ?? '').trim()
  if (
    email.length === 0 ||
    email.length > 254 ||
    /[\u0000-\u001F\u007F]/.test(email)
  ) {
    return ''
  }

  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : ''
}

function readSelection(params: URLSearchParams): PlanSelection | null {
  const date = params.get('date')
  const time = params.get('time')
  const plan = params.get('plan')

  if (!isValidDateString(date) || !isValidTimeString(time) || !isPlanId(plan)) {
    return null
  }

  return { date, time, plan }
}

function readLegacySharedState(params: URLSearchParams): SharedState {
  const isReply =
    params.get('reply') === '1' || params.get('mode') === 'reply'
  const from =
    cleanName(params.get('from')) || (isReply ? 'you' : 'Me')
  const to = cleanName(params.get('to')) || (isReply ? 'Me' : 'you')

  return {
    isReply,
    from,
    to,
    whatsapp: cleanWhatsAppNumber(params.get('wa')),
    email: cleanEmailAddress(params.get('email')),
    notificationKey: cleanNotificationKey(params.get('wf')),
    selection: isReply ? readSelection(params) : null,
  }
}

/**
 * The compact payload is version + kind + fields joined with a unit separator
 * and Base64URL-encoded. Control characters are stripped from user values, so
 * the separator can never appear inside a field.
 */
function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)

  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

function decodeBase64Url(value: string): Uint8Array | null {
  if (
    value.length === 0 ||
    value.length > MAX_COMPACT_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) {
    return null
  }

  const normalized = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded =
    normalized + '='.repeat((4 - (normalized.length % 4)) % 4)

  try {
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index)
    }
    return bytes
  } catch {
    return null
  }
}

function compactValue(fields: string[]): string {
  return encodeBase64Url(
    [COMPACT_VERSION, ...fields].join(FIELD_SEPARATOR),
  )
}

function decodeCompactState(encoded: string): SharedState | null {
  const bytes = decodeBase64Url(encoded)
  if (!bytes) return null

  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }

  const [version, kind, ...fields] = text.split(FIELD_SEPARATOR)
  if (version !== COMPACT_VERSION) return null

  if (kind === COMPACT_PROPOSAL) {
    if (fields.length < 2 || fields.length > 5) return null

    const [fromRaw, toRaw, waRaw = '', emailRaw = '', wfRaw = ''] = fields
    return {
      isReply: false,
      from: cleanName(fromRaw) || 'Me',
      to: cleanName(toRaw) || 'you',
      whatsapp: cleanWhatsAppNumber(waRaw),
      email: cleanEmailAddress(emailRaw),
      notificationKey: cleanNotificationKey(wfRaw),
      selection: null,
    }
  }

  if (kind === COMPACT_REPLY) {
    if (fields.length !== 5) return null

    const [fromRaw, toRaw, date, time, plan] = fields
    if (
      !isValidDateString(date) ||
      !isValidTimeString(time) ||
      !isPlanId(plan)
    ) {
      return null
    }

    return {
      isReply: true,
      from: cleanName(fromRaw) || 'you',
      to: cleanName(toRaw) || 'Me',
      whatsapp: '',
      email: '',
      notificationKey: '',
      selection: { date, time, plan },
    }
  }

  return null
}

export function readSharedState(
  search = typeof window === 'undefined' ? '' : window.location.search,
): SharedState {
  const params = new URLSearchParams(search)
  const compact = params.get('d')

  if (compact) {
    const state = decodeCompactState(compact)
    if (state) return state
  }

  // Backward compatibility: links generated before compact encoding still work.
  return readLegacySharedState(params)
}

export function getBaseUrl(): string {
  const url = new URL(window.location.href)
  url.search = ''
  url.hash = ''
  return url.toString()
}

export function isLocalPreview(): boolean {
  if (typeof window === 'undefined') return false
  if (window.location.protocol === 'file:') return true

  return ['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(
    window.location.hostname,
  )
}

export function buildProposalUrl({
  from,
  to,
  whatsapp,
  whatsappCountryCode,
  email,
  notificationKey,
}: ProposalLinkOptions): string {
  const url = new URL(getBaseUrl())
  const sender = cleanName(from) || 'Me'
  const recipient = cleanName(to) || 'you'
  const phone = whatsappCountryCode
    ? normalizeWhatsAppNumber(whatsapp, whatsappCountryCode)
    : cleanWhatsAppNumber(whatsapp)
  const address = cleanEmailAddress(email)
  const key = cleanNotificationKey(notificationKey)

  const fields = [sender, recipient, phone, address, key]
  while (fields.length > 2 && fields[fields.length - 1] === '') fields.pop()

  url.searchParams.set(
    'd',
    compactValue([COMPACT_PROPOSAL, ...fields]),
  )
  return url.toString()
}

export function buildReplyUrl(
  selection: PlanSelection,
  responder: string,
  originalSender: string,
): string {
  const url = new URL(getBaseUrl())
  const from = cleanName(responder) || 'you'
  const to = cleanName(originalSender) || 'Me'

  url.searchParams.set(
    'd',
    compactValue([
      COMPACT_REPLY,
      from,
      to,
      selection.date,
      selection.time,
      selection.plan,
    ]),
  )
  return url.toString()
}
