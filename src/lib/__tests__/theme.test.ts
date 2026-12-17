import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Regression: Talha reported dark/light both not working. Root cause was the
// toggle adding/removing the `dark` class while index.css had NO .dark rules
// and the premium layer hardcoded light surfaces — class changed, nothing
// visibly switched. Guard the full path: toggle -> class -> tokens.
const css = readFileSync('src/index.css', 'utf8');
const nav = readFileSync('src/components/layout/TopNav.tsx', 'utf8');
const html = readFileSync('index.html', 'utf8');

test('theme toggle: state, html.dark class, persistence, default light', () => {
  assert.ok(nav.includes("localStorage.getItem('theme') === 'dark'"));
  assert.ok(nav.includes("document.documentElement.classList.add('dark')"));
  assert.ok(nav.includes("document.documentElement.classList.remove('dark')"));
  assert.ok(nav.includes("localStorage.setItem('theme', 'dark')"));
  assert.ok(nav.includes("localStorage.setItem('theme', 'light')"));
  assert.ok(nav.includes('setIsDarkMode(!isDarkMode)'));
  assert.ok(!nav.includes('prefers-color-scheme')); // default light
  assert.ok(html.includes("localStorage.getItem('theme')")); // pre-paint, no flash
});

test('dark tokens: surfaces, neutrals, status tints, tables, inputs flip', () => {
  const dark = css.slice(css.indexOf('html.dark {'));
  for (const token of [
    '--color-content-bg: #14100c', '--color-card-bg: #1e1811',
    '--color-slate-50: #1a140e', '--color-slate-900: #faf3e0',
    '--color-violet-50:', '--color-emerald-100:', '--color-rose-100:',
    'color-scheme: dark', 'html.dark .glass-card', 'html.dark .bg-white',
    'html.dark input', 'html.dark table thead th',
  ]) assert.ok(dark.includes(token), `missing ${token}`);
  assert.ok(css.includes('@custom-variant dark'));
  // Print stays white in both modes.
  assert.ok(css.includes('@media print'));
});

// Regression: Talha could not see the top tabs in dark mode. The dark token
// layer redefines --color-amber-50/100/200 as DARK surfaces (for bg tints),
// so text-amber-50/100/200 on the always-dark premium header/login/dashboard
// became dark-brown text on charcoal. Those surfaces must use explicit
// cream hex text that the token layer cannot invert.
test('dark mode: tabs and premium-dark surfaces use non-invertible cream text', () => {
  const surfaces = [
    'src/components/layout/TopNav.tsx',
    'src/pages/Login.tsx',
    'src/pages/Dashboard.tsx',
    'src/pages/NewSale.tsx',
  ];
  for (const file of surfaces) {
    const src = readFileSync(file, 'utf8');
    assert.ok(!/text-(amber|emerald|violet|yellow)-(50|100|200)\b/.test(src),
      `${file} uses a light-shade text class the dark tokens invert to dark`);
    assert.ok(!/hover:text-amber-(50|100|200)\b/.test(src), `${file} hover text inverts`);
  }
  // Inactive tab cream at readable opacity; active tab gold.
  assert.ok(nav.includes('text-[#fef3c7]/85'));
  assert.ok(nav.includes('text-amber-300'));
  assert.ok(nav.includes('dark:text-[#fffbeb]')); // dropdown items
});
