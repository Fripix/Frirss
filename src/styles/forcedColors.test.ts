import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (p: string) => fs.readFileSync(path.resolve(__dirname, p), 'utf8');
const css = read('index.css');
const start = css.indexOf('@media (forced-colors: active)');
const block = start < 0 ? '' : css.slice(start);

/*
 * « Contraste élevé » de Windows efface les fonds et les ombres : un
 * interrupteur, un choix ou la ligne ouverte ne montraient plus leur état.
 * jsdom ne connaît pas ce mode : le rendu se vérifie dans Chromium
 * (`Emulation.setEmulatedMedia`, forced-colors), ici on garde les règles.
 */
describe('couleurs forcées : l’état se voit encore', () => {
  it.each([
    ".toggle-switch[aria-checked='true']", "[data-switch='on']", "[role='radio'][aria-checked='true']",
    ".option-toggle--on", "button[aria-pressed='true']", "[data-sample='on']", "[data-sample='off']",
    "[data-sample='inherited']", '[data-chosen]', '.article-row-active', '.article-card--active',
    '.sidebar-feed-active', '.server-seg-active', ".palette__item[data-active='true']",
    ".prefs-nav-item[aria-current='page']", ".prefs-theme-preset[aria-pressed='true']", '.article-row__unread',
  ])('%s', (sel) => {
    expect(block).toContain(sel);
  });

  it('les pastilles et vignettes de couleur gardent leurs couleurs', () => {
    expect(block).toMatch(/\.label-swatch-grid button, \.prefs-keep-colors \{ forced-color-adjust: none; \}/);
  });

  it('rien ne sort de ce mode : aucune de ces accroches n’a de règle ailleurs', () => {
    expect(css.slice(0, start)).not.toMatch(/\[data-chosen|\[data-switch|\[data-sample|prefs-theme-preset|prefs-keep-colors|article-row__unread|forced-color/);
  });

  // Une accroche renommée dans un composant éteindrait la règle sans bruit.
  it.each([
    ['../components/Preferences/AppearanceTab.tsx', ['prefs-theme-preset', 'prefs-keep-colors', 'data-chosen']],
    ['../components/Preferences/ThemePreview.tsx', ['prefs-keep-colors']],
    ['../components/Preferences/LabelsTab.tsx', ['prefs-keep-colors', 'label-swatch-grid']],
    ['../components/Preferences/AdminTab.tsx', ['data-switch', 'data-chosen']],
    ['../components/Preferences/OfflineTab.tsx', ['data-chosen']],
    ['../components/Preferences/ai/RoutingKey.tsx', ['data-sample={state}']],
    ['../components/Sidebar/Sidebar.tsx', ['data-chosen', 'sidebar-feed-active']],
    ['../components/ArticleList/ArticleList.tsx', ['article-row__unread', 'article-row-active']],
  ])('%s porte ses accroches', (file, hooks) => {
    for (const h of hooks) expect(read(file)).toContain(h);
  });
});
