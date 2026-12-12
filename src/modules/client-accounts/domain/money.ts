import { MAX_ENTRY_AMOUNT } from './client-account.constants.js';

/**
 * Whole-dinar amounts, exact. The API exchanges them as decimal-digit
 * strings ("125000"); in code they are `bigint`; the database holds
 * `numeric(14,0)` (returned by `pg` as a string). No floating point is ever
 * involved: a JSON number is accepted only when it is a safe integer.
 */
const DIGITS = /^\d{1,13}$/;

/** Parse a request amount (integer string or safe-integer number) → bigint, or `null`. */
export function parseAmount(raw: unknown): bigint | null {
  let text: string;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return null;
    text = String(raw);
  } else if (typeof raw === 'string') {
    // Arabic-Indic digits and grouping separators are common in typed input.
    text = raw
      .trim()
      .replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
      .replace(/[,\s٬]/g, '');
  } else {
    return null;
  }
  if (!DIGITS.test(text)) return null;
  const value = BigInt(text);
  if (value <= 0n || value > MAX_ENTRY_AMOUNT) return null;
  return value;
}

/** A `numeric` column value (string from `pg`) → bigint. */
export function fromDb(value: string | number | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const text = String(value);
  // numeric(14,0) never carries a fraction; tolerate a ".0" rendering defensively.
  const whole = text.includes('.') ? text.slice(0, text.indexOf('.')) : text;
  return BigInt(whole);
}

/** bigint → the API's amount string. */
export function toApi(value: bigint): string {
  return value.toString();
}
