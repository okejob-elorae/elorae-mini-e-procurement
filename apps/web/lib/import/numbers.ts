import { Decimal } from "decimal.js";

/** Half-up to 2 decimals on the typed decimal text, so 1.005 becomes 1.01 (binary `Math.round` gives 1.00). */
export function roundTo2Decimals(value: number): number {
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

/**
 * Text such as `33.500` or `1.250.000`: Indonesian thousands dots, not a decimal point. Read as a
 * decimal it would silently become 33.5, so an amount column refuses it. Only a TEXT cell can carry
 * this; a real number cell has already been resolved by Excel.
 */
export function hasThousandsDots(text: string): boolean {
  return /^-?[1-9]\d{0,2}(?:\.\d{3})+$/.test(text.trim());
}
