import { describe, expect, it } from 'vitest';
import { formatMoney, parseMoneyToCents, percent } from './money';

describe('money', () => {
  it('parses yuan into integer cents', () => {
    expect(parseMoneyToCents('120.50')).toBe(12050);
    expect(parseMoneyToCents('¥1,234.56')).toBe(123456);
    expect(parseMoneyToCents('0')).toBe(0);
  });

  it('formats cents without floating point drift', () => {
    expect(formatMoney(12050)).toBe('¥120.50');
    expect(formatMoney(100000)).toBe('¥1,000');
    expect(formatMoney(0)).toBe('¥0');
  });

  it('clamps percentages', () => {
    expect(percent(5, 10)).toBe(50);
    expect(percent(10, 0)).toBe(0);
    expect(percent(11, 10)).toBe(100);
  });
});
