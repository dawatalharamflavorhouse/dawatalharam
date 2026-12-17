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
