export function idf(df: number, n: number): number {
  return Math.log(1 + n / (df + 0.5));
}

export function buildIdfFn(dfLookup: (token: string) => number, n: number): (token: string) => number {
  return (token: string) => idf(dfLookup(token), n);
}
