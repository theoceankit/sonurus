import type { Speaker } from '../../api/types'

// Speaker emails as the UI checks them before it sends them. The backend keeps them and
// has the last word; the rules here are the same, so a refusal is rare.

export const EMAIL_RULE = 'Enter an email address such as name@example.com.'

// An address as it is kept: no spaces around, lower case.
export const normalizeEmail = (text: string) => text.trim().toLowerCase()

// One @ with something on both sides, no spaces, up to 254 characters. No more than
// that: an address only has to match an invitee's.
export function isEmail(text: string): boolean {
  const email = normalizeEmail(text)
  const [local, domain, ...more] = email.split('@')
  return Boolean(local && domain) && more.length === 0 && !/\s/.test(email) && email.length <= 254
}

// Why the address cannot be kept, or undefined: not an address, or another speaker's.
export function emailProblem(text: string, others: readonly Pick<Speaker, 'name' | 'emails'>[]): string | undefined {
  if (!isEmail(text)) return EMAIL_RULE
  const email = normalizeEmail(text)
  const owner = others.find(speaker => speaker.emails.includes(email))
  return owner ? `${email} is used by ${owner.name ?? 'another speaker'}.` : undefined
}

// A refusal of the backend that is about an email, to show under the email field.
export const isEmailRefusal = (error: unknown) =>
  typeof (error as { code?: unknown } | null)?.code === 'string' && (error as { code: string }).code.startsWith('email_')
