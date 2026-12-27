export function parseMoneyToCents(input: string | number | null | undefined): number {
  const raw = String(input ?? '').replace(/[¥,\s]/g, '').trim();
  if (!raw) return 0;
  const value = Number(raw);
  if (!Number.isFinite(value)) return NaN;
  return Math.round(value * 100);
}

export function formatMoney(cents: number, options: { symbol?: boolean; decimals?: boolean } = {}): string {
  const value = Number(cents || 0) / 100;
  const negative = value < 0;
  const abs = Math.abs(value);
  const showDecimals = options.decimals ?? Math.abs(abs % 1) > 0.000001;
  return `${negative ? '-' : ''}${options.symbol === false ? '' : '¥'}${abs.toLocaleString('zh-CN', {
    minimumFractionDigits: showDecimals ? 2 : 0,
    maximumFractionDigits: showDecimals ? 2 : 0
  })}`;
}

export function formatMoneyPlain(cents: number): string {
  return formatMoney(cents, { symbol: false, decimals: true });
}

export function sum(list: number[]): number {
  return list.reduce((acc, n) => acc + Number(n || 0), 0);
}

export function percent(part: number, total: number): number {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((part / total) * 100)));
}
