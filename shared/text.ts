/** Lowercase, without diacritics (č→c, š→s, ž→z, đ→dj), single spaces: for comparing names and cities. */
export function fold(value: string): string {
  return value
    .toLowerCase()
    .replace(/[đð]/g, 'dj')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One line of user text: no control characters, single spaces, trimmed. */
export function cleanLine(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Several lines of user text: control characters removed, at most two blank lines in a row, trimmed. */
export function cleanBlock(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/[\p{Cc}\p{Cf}](?<!\n)/gu, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const PHONE_RE = /(?:(?:\+|00)\s*381[\s./()-]*0?|\b0)\d(?:[\s./-]*\d){6,9}\b/g;
const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
export const PHONE_PLACEHOLDER = '[telefon na PA]';
export const EMAIL_PLACEHOLDER = '[mejl na PA]';

/** Sellers often put their phone number or email in the description; the app never stores them. */
export function redactContacts(text: string): string {
  return text.replace(EMAIL_RE, EMAIL_PLACEHOLDER).replace(PHONE_RE, PHONE_PLACEHOLDER);
}
