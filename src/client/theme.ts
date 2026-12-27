export type Theme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'ledger.theme';
export const THEME_COLORS: Record<Theme, string> = {
  dark: '#15161A',
  light: '#F5F6F7'
};

export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  root.style.backgroundColor = theme === 'light' ? '#F5F6F7' : '#0C0D10';
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // 本地存储不可用时只在当前页面生效，不阻断切换。
  }
  const meta = document.getElementById('theme-color-meta');
  if (meta) meta.setAttribute('content', THEME_COLORS[theme]);
}
