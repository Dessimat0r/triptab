export function allocateExact(amount: number, weights: bigint[], tieOrder: number[] = weights.map((_, index) => index)): number[] {
  const denominator = weights.reduce((value, weight) => value + weight, BigInt(0));
  if (!denominator) return weights.map(() => 0);
  const numerators = weights.map(weight => BigInt(amount) * weight);
  const output = numerators.map(value => Number(value / denominator));
  const remaining = amount - output.reduce((a, b) => a + b, 0);
  const order = numerators.map((value, index) => ({ index, remainder: value % denominator }))
    .sort((a, b) => a.remainder === b.remainder ? tieOrder[a.index] - tieOrder[b.index] : a.remainder > b.remainder ? -1 : 1);
  for (let index = 0; index < remaining; index++) output[order[index].index]++;
  return output;
}
