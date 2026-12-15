/**
 * Seeded, platform-independent pseudo-random numbers for fixture generation.
 *
 * SFC32 on 32-bit integer operations only, so the same seed produces the same
 * fixtures on every engine and operating system. No Math.random, no floats
 * feed a money value: amounts are drawn as integers.
 */
export class Rng {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number) {
    // SplitMix32 expands the seed into the four state words.
    let s = seed >>> 0;
    const next = () => {
      s = (s + 0x9e3779b9) >>> 0;
      let z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.a = next(); this.b = next(); this.c = next(); this.d = next();
    for (let i = 0; i < 12; i++) this.u32();
  }

  u32(): number {
    const t = (((this.a + this.b) >>> 0) + this.d) >>> 0;
    this.d = (this.d + 1) >>> 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) >>> 0;
    this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0;
    this.c = (this.c + t) >>> 0;
    return t;
  }

  /** Uniform integer in [lo, hi], by rejection (no modulo bias). */
  int(lo: number, hi: number): number {
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || hi < lo) throw new Error(`Bad range ${lo}..${hi}`);
    const span = hi - lo + 1;
    if (span > 0x100000000) throw new Error(`Range too wide: ${lo}..${hi}`);
    const limit = Math.floor(0x100000000 / span) * span;
    let x = this.u32();
    while (x >= limit) x = this.u32();
    return lo + (x % span);
  }

  bool(numerator = 1, denominator = 2): boolean { return this.int(1, denominator) <= numerator; }
  pick<T>(values: readonly T[]): T { return values[this.int(0, values.length - 1)]; }

  /** k distinct values of `values`, kept in their original order. */
  subset<T>(values: readonly T[], k: number): T[] {
    const chosen = new Set<number>();
    while (chosen.size < k) chosen.add(this.int(0, values.length - 1));
    return values.filter((_, index) => chosen.has(index));
  }

  shuffle<T>(values: readonly T[]): T[] {
    const out = [...values];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  hex(length: number): string {
    let out = '';
    while (out.length < length) out += this.u32().toString(16).padStart(8, '0');
    return out.slice(0, length);
  }

  /** Log-uniform integer in [lo, hi]: many small receipts, some large ones. */
  logInt(lo: number, hi: number): number {
    // Integer-only: choose a decade bucket, then a uniform value inside it.
    const buckets: [number, number][] = [];
    for (let start = lo; start <= hi; start *= 10) buckets.push([start, Math.min(hi, start * 10 - 1)]);
    const [a, b] = this.pick(buckets);
    return this.int(a, b);
  }
}
