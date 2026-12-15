/**
 * Exact rational arithmetic for the independent financial oracle (package 2.1).
 *
 * Independence: this module, like every oracle module except `triptab.ts`,
 * imports nothing from TripTab's `lib/`. A test (`independence.test.ts`)
 * enforces that. Values are BigInt numerator / positive BigInt denominator in
 * lowest terms; no floating-point value is ever used for money or weights.
 */

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TEN = BigInt(10);

function gcd(a: bigint, b: bigint): bigint {
  if (a < ZERO) a = -a;
  if (b < ZERO) b = -b;
  while (b) [a, b] = [b, a % b];
  return a;
}

export class Q {
  readonly n: bigint;
  readonly d: bigint;

  private constructor(n: bigint, d: bigint) {
    this.n = n;
    this.d = d;
  }

  static of(n: bigint | number, d: bigint | number = 1): Q {
    const num = typeof n === 'bigint' ? n : BigInt(n);
    let den = typeof d === 'bigint' ? d : BigInt(d);
    if (typeof n === 'number' && !Number.isSafeInteger(n)) throw new Error(`Q.of needs a safe integer, got ${n}`);
    if (typeof d === 'number' && !Number.isSafeInteger(d)) throw new Error(`Q.of needs a safe integer, got ${d}`);
    if (den === ZERO) throw new Error('Division by zero');
    let top = num;
    if (den < ZERO) { top = -top; den = -den; }
    const g = gcd(top, den) || ONE;
    return new Q(top / g, den / g);
  }

  static readonly zero = Q.of(0);
  static readonly one = Q.of(1);

  /**
   * The exact value of a decimal numeral as written, for example a stored
   * exchange rate (`0.0052`), a two-decimal percentage (`33.33`) or a unit
   * quantity (`1.333333`). Accepts JavaScript's own number text, including
   * exponent notation (`5.2e-7`), which is how a stored rate is serialised.
   */
  static decimal(text: string | number): Q {
    const source = typeof text === 'number' ? String(text) : text.trim();
    const match = /^([+-]?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(source);
    if (!match) throw new Error(`Not a decimal numeral: ${source}`);
    const [, sign, whole, fraction = '', exponentText = '0'] = match;
    const digits = BigInt(whole + fraction) * (sign === '-' ? -ONE : ONE);
    const exponent = Number(exponentText) - fraction.length;
    return exponent >= 0 ? Q.of(digits * TEN ** BigInt(exponent)) : Q.of(digits, TEN ** BigInt(-exponent));
  }

  add(other: Q): Q { return Q.of(this.n * other.d + other.n * this.d, this.d * other.d); }
  sub(other: Q): Q { return Q.of(this.n * other.d - other.n * this.d, this.d * other.d); }
  mul(other: Q): Q { return Q.of(this.n * other.n, this.d * other.d); }
  div(other: Q): Q {
    if (other.n === ZERO) throw new Error('Division by zero');
    return Q.of(this.n * other.d, this.d * other.n);
  }
  neg(): Q { return Q.of(-this.n, this.d); }

  cmp(other: Q): number {
    const left = this.n * other.d;
    const right = other.n * this.d;
    return left < right ? -1 : left > right ? 1 : 0;
  }
  eq(other: Q): boolean { return this.n === other.n && this.d === other.d; }
  isZero(): boolean { return this.n === ZERO; }
  isInteger(): boolean { return this.d === ONE; }
  sign(): number { return this.n < ZERO ? -1 : this.n > ZERO ? 1 : 0; }

  /** Largest integer not above the value. */
  floor(): bigint {
    const q = this.n / this.d;
    return this.n < ZERO && q * this.d !== this.n ? q - ONE : q;
  }
  ceil(): bigint {
    const f = this.floor();
    return f * this.d === this.n ? f : f + ONE;
  }
  /** Fractional part in [0, 1). */
  frac(): Q { return this.sub(Q.of(this.floor())); }
  /** Round half away from zero, as a receipt prints a half-penny for a non-negative amount. */
  roundHalfUp(): bigint {
    if (this.n < ZERO) return -this.neg().roundHalfUp();
    return this.add(Q.of(1, 2)).floor();
  }

  toNumber(): number {
    if (!this.isInteger()) throw new Error(`Not an integer: ${this.toString()}`);
    const value = Number(this.n);
    if (!Number.isSafeInteger(value)) throw new Error(`Out of safe range: ${this.toString()}`);
    return value;
  }
  toString(): string { return this.d === ONE ? this.n.toString() : `${this.n}/${this.d}`; }
}

export const sum = (values: Iterable<Q>): Q => {
  let total = Q.zero;
  for (const value of values) total = total.add(value);
  return total;
};

export const big = (value: number): bigint => {
  if (!Number.isSafeInteger(value)) throw new Error(`Not a safe integer: ${value}`);
  return BigInt(value);
};
