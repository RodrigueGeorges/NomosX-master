/**
 * Arithmetic a paper must pass, whatever its subject. Written from the published
 * formulas, no third-party code. Doubt goes to the authors: rounding and one-sided
 * tests are accepted. A hit means "check this number", never "misconduct".
 */
function logGamma(x: number): number {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.001208650973866179, -0.000005395239384953];
  const t = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  return -t + Math.log((2.5066282746310005 * c.reduce((s, v, i) => s + v / (x + 1 + i), 1.000000000190015)) / x);
}

/** Regularised incomplete beta, continued fraction. */
function beta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x > (a + 1) / (a + b + 2)) return 1 - beta(1 - x, b, a);
  const tiny = 1e-300;
  const safe = (v: number) => (Math.abs(v) < tiny ? tiny : v);
  let c = 1, d = 1 / safe(1 - ((a + b) * x) / (a + 1)), h = d;
  for (let m = 1; m <= 500; m++) {
    const even = (m * (b - m) * x) / ((a + 2 * m - 1) * (a + 2 * m));
    d = 1 / safe(1 + even * d); c = safe(1 + even / c); h *= d * c;
    const odd = (-(a + m) * (a + b + m) * x) / ((a + 2 * m) * (a + 2 * m + 1));
    d = 1 / safe(1 + odd * d); c = safe(1 + odd / c);
    h *= d * c;
    if (Math.abs(d * c - 1) < 1e-12) break;
  }
  return (Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)) * h) / a;
}

/** Upper tail of the regularised incomplete gamma. */
function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  const front = Math.exp(-x + a * Math.log(x) - logGamma(a));
  if (x < a + 1) {
    let sum = 1 / a, term = sum;
    for (let n = 1; n < 1000; n++) { term *= x / (a + n); sum += term; if (term < sum * 1e-14) break; }
    return 1 - sum * front;
  }
  let b = x + 1 - a, c = 1e300, d = 1 / b, h = d;
  for (let i = 1; i < 1000; i++) {
    const an = -i * (i - a);
    b += 2; d = 1 / (an * d + b); c = b + an / c;
    h *= d * c;
    if (Math.abs(d * c - 1) < 1e-14) break;
  }
  return front * h;
}

export const pValue = {
  t: (t: number, df: number) => beta(df / (df + t * t), df / 2, 0.5),
  F: (f: number, a: number, b: number) => (f <= 0 ? 1 : beta(b / (b + a * f), b / 2, a / 2)),
  chi2: (x: number, df: number) => gammaQ(df / 2, x / 2),
  z: (z: number) => gammaQ(0.5, (z * z) / 2),
  r: (r: number, df: number) => (Math.abs(r) >= 1 ? 0 : pValue.t(r * Math.sqrt(df / (1 - r * r)), df)),
};

const half = (s: string) => 0.5 * 10 ** -(s.split('.')[1]?.length ?? 0);
const NUM = String.raw`-?\d*\.?\d+`;
const P = String.raw`\s*,?\s*(?:two-tailed\s*)?p\s*([<>=])\s*(\d*\.\d+)`;

export function statIssues(raw: string): string[] {
  const text = raw.replace(/[\u2212\u2013]/g, '-').replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/\s+/g, ' ');
  const issues: string[] = [];

  const recompute = (whole: string, stat: string, sign: string, p: string, f: (v: number) => number, twoSided: boolean) => {
    const v = Math.abs(Number(stat)), h = half(stat);
    const high = f(Math.max(0, v - h)), low = f(v + h);
    if (!Number.isFinite(high) || !Number.isFinite(low)) return;
    const said = Number(p), u = half(p);
    const fits = (lo: number, hi: number) => (sign === '=' ? hi >= said - u && lo <= said + u : sign === '<' ? lo < said : hi > said);
    if (fits(low, high) || (twoSided && fits(low / 2, high / 2))) return;
    issues.push(`"${whole.trim()}" gives p = ${f(v).toPrecision(2)}`);
  };
  for (const m of text.matchAll(new RegExp(String.raw`\bt\s*\(\s*(\d*\.?\d+)\s*\)\s*=\s*(${NUM})${P}`, 'g'))) recompute(m[0], m[2], m[3], m[4], v => pValue.t(v, Number(m[1])), true);
  for (const m of text.matchAll(new RegExp(String.raw`\br\s*\(\s*(\d+)\s*\)\s*=\s*(${NUM})${P}`, 'g'))) recompute(m[0], m[2], m[3], m[4], v => pValue.r(v, Number(m[1])), true);
  for (const m of text.matchAll(new RegExp(String.raw`\bF\s*\(\s*(\d*\.?\d+)\s*,\s*(\d*\.?\d+)\s*\)\s*=\s*(${NUM})${P}`, 'g'))) recompute(m[0], m[3], m[4], m[5], v => pValue.F(v, Number(m[1]), Number(m[2])), false);
  // The square must be written: in "chi(2)" the 2 may be the exponent.
  for (const m of text.matchAll(new RegExp(String.raw`(?:\u03c7|\u03a7|\bchi)[\s-]*(?:2|\u00b2|squared?)\s*\(\s*(\d+)(?:\s*,\s*N\s*=\s*\d+)?\s*\)\s*=\s*(${NUM})${P}`, 'gi'))) recompute(m[0], m[2], m[3], m[4], v => pValue.chi2(v, Number(m[1])), false);
  for (const m of text.matchAll(new RegExp(String.raw`\bz\s*=\s*(${NUM})${P}`, 'gi'))) recompute(m[0], m[1], m[2], m[3], v => pValue.z(v), true);

  // An estimate lies inside its own confidence interval. Signs are often left to the prose.
  for (const m of text.matchAll(new RegExp(String.raw`(${NUM})%?\s*[([]\s*9[059]%\s*(?:CI|confidence interval)\s*[:=,]?\s*[([]?\s*(${NUM})%?\s*(?:to|,|;|-)\s*(${NUM})`, 'gi'))) {
    const [x, a, b] = [m[1], m[2], m[3]].map(Number);
    const [lo, hi] = [Math.min(a, b), Math.max(a, b)];
    // The number before the interval can be a margin of error or a p-value, not the estimate.
    if (/(?:\u00b1|\+\/-|\b(?:SE|SD|SEM|p)\s*[=<>:]?)\s*$/i.test(text.slice(Math.max(0, m.index! - 12), m.index!))) continue;
    if (a <= b && ![x, -x].some(v => v >= lo && v <= hi)) issues.push(`"${m[0].trim()}": the estimate is outside its interval`);
  }
  // Count, total and percentage. One full unit of the last digit is allowed.
  for (const m of text.matchAll(/\b(\d+)\s*(?:of|out of|\/)\s*(\d+)\s*(?:[a-z]+\s*){0,3}[([]\s*(\d+(?:\.\d+)?)\s*%\s*[)\]]/gi)) {
    const [n, total, pct] = [m[1], m[2], m[3]].map(Number);
    if (total > 0 && n <= total && Math.abs((100 * n) / total - pct) > 2 * half(m[3]) + 1e-9) issues.push(`"${m[0].trim()}" is ${((100 * n) / total).toFixed(1)}%`);
  }
  return [...new Set(issues)];
}
