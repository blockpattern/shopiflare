/**
 * Pricing engine (spec v2 section 4.1). Pure: no I/O, no floats for money.
 *
 * Money is integer minor units (cents). Exchange rates are integer micro-units
 * (1.000000 = 1_000_000) meaning "units of the target currency per 1 USD".
 */

export interface RoundingRule {
  /** Round up to the next multiple of this many minor units. 1000 = next 10.00. */
  stepMinor: number;
  /** Subtract this many minor units from the boundary. 1 gives x9.99. */
  endingMinor: number;
}

export const DEFAULT_ROUNDING: RoundingRule = { stepMinor: 1000, endingMinor: 1 };

const MICRO = 1_000_000;

function assertNonNegativeInt(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer, got ${value}`);
  }
}

/**
 * Convert a USD minor-unit amount into the target currency, rounding to the
 * nearest minor unit (half up) with integer arithmetic only.
 */
export function convertMinor(baseUsdMinor: number, rateMicro: number): number {
  assertNonNegativeInt("baseUsdMinor", baseUsdMinor);
  assertNonNegativeInt("rateMicro", rateMicro);
  const product = baseUsdMinor * rateMicro;
  if (!Number.isSafeInteger(product)) {
    throw new RangeError("price conversion overflows a safe integer");
  }
  return Math.floor((product + MICRO / 2) / MICRO);
}

/**
 * Local price for one currency: convert, then round UP to the next
 * `stepMinor` boundary and subtract `endingMinor`.
 *
 * Guarantee: the result is always >= the converted amount (never rounds below it).
 * A converted amount that already sits on an x9.99 price is unchanged; one that sits
 * exactly on a boundary (for example 100.00) moves up one step (109.99). Use a manual
 * override if that is not wanted (spec section 4.1).
 */
export function localPriceMinor(
  baseUsdMinor: number,
  rateMicro: number,
  rule: RoundingRule = DEFAULT_ROUNDING,
): number {
  const { stepMinor, endingMinor } = rule;
  if (!Number.isSafeInteger(stepMinor) || stepMinor < 1) {
    throw new RangeError(`stepMinor must be a positive safe integer, got ${stepMinor}`);
  }
  assertNonNegativeInt("endingMinor", endingMinor);
  if (endingMinor >= stepMinor) {
    throw new RangeError("endingMinor must be smaller than stepMinor");
  }
  const raw = convertMinor(baseUsdMinor, rateMicro);
  return Math.ceil((raw + endingMinor) / stepMinor) * stepMinor - endingMinor;
}
