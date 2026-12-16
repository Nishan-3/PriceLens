export const round = (value: number) => Number(value.toFixed(2));
export const ratio = (n: number, d: number) => d === 0 ? null : round(n/d);
export const percent = (n: number, d: number) => ratio(n*100,d);
export const change = (before: number, after: number) => percent(after-before,before);
export const reduction = (before: number, after: number) => percent(before-after,before);
export function percentiles(samples: number[]) {
  const sorted = [...samples].sort((a,b) => a-b);
  const get = (p: number, min: number) => sorted.length < min ? null :
    Number(sorted[Math.ceil(p * sorted.length) - 1]!.toFixed(4));
  return { n: sorted.length, p50: get(.5,2), p95: get(.95,20), p99: get(.99,100) };
}
