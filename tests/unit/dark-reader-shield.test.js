import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import {
  DarkReaderShield,
  isDarkReaderFilterActive,
  isDarkReaderDynamicActive,
  hasInvertedAncestor,
  stripDarkReaderInlineAttrs,
  resolveHostTheme,
} from '../../src/content/dark-reader-shield.js';

const flushMicrotasks = async (turns = 6) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

describe('DarkReaderShield (Phase 95)', () => {
  beforeEach(() => {
    DarkReaderShield.destroy();
    document.documentElement.removeAttribute('data-darkreader-mode');
    document.documentElement.removeAttribute('data-darkreader-scheme');
    document.documentElement.removeAttribute('dark');
    document.documentElement.style.filter = '';
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  afterEach(() => {
    DarkReaderShield.destroy();
    jest.restoreAllMocks();
  });

  test('detects Dark Reader Filter / Filter+ mode and applies counter-invert unless an ancestor already inverts', () => {
    document.documentElement.setAttribute('data-darkreader-mode', 'filter+');
    expect(isDarkReaderFilterActive(document)).toBe(true);
    expect(isDarkReaderDynamicActive(document)).toBe(false);

    const root = document.createElement('div');
    document.body.appendChild(root);

    DarkReaderShield.attach(root);
    expect(root.classList.contains('yousub-dr-counter-invert')).toBe(true);

    // Ancestor with inline invert() prevents double-inversion
    const wrapper = document.createElement('div');
    wrapper.style.filter = 'invert(1) hue-rotate(180deg)';
    const nested = document.createElement('div');
    wrapper.appendChild(nested);
    document.body.appendChild(wrapper);

    expect(hasInvertedAncestor(nested, document)).toBe(true);
    DarkReaderShield.attach(nested);
    expect(nested.classList.contains('yousub-dr-counter-invert')).toBe(false);

    // Turning off Dark Reader filter removes class on refresh
    document.documentElement.removeAttribute('data-darkreader-mode');
    DarkReaderShield.refresh();
    expect(root.classList.contains('yousub-dr-counter-invert')).toBe(false);
  });

  test('detects Dark Reader Dynamic mode and strips data-darkreader-inline-* attributes on attach and live mutations', async () => {
    document.documentElement.setAttribute('data-darkreader-mode', 'dynamic');
    expect(isDarkReaderDynamicActive(document)).toBe(true);
    expect(isDarkReaderFilterActive(document)).toBe(false);

    const root = document.createElement('div');
    root.setAttribute('data-darkreader-inline-bgcolor', '');
    const child = document.createElement('span');
    child.setAttribute('data-darkreader-inline-color', '');
    root.appendChild(child);
    document.body.appendChild(root);

    DarkReaderShield.attach(root);
    expect(root.hasAttribute('data-darkreader-inline-bgcolor')).toBe(false);
    expect(child.hasAttribute('data-darkreader-inline-color')).toBe(false);

    // Simulate Dark Reader mutating a child dynamically afterwards
    child.setAttribute('data-darkreader-inline-border', '');
    await flushMicrotasks();
    expect(child.hasAttribute('data-darkreader-inline-border')).toBe(false);

    // Direct helper counts stripped attributes
    child.setAttribute('data-darkreader-inline-fill', '');
    child.setAttribute('data-darkreader-inline-stroke', '');
    expect(stripDarkReaderInlineAttrs(root)).toBe(2);
  });

  test('resolves host theme for dark, light, and system modes and reacts to html[dark] attribute changes', async () => {
    expect(resolveHostTheme('dark', document)).toBe('dark');
    expect(resolveHostTheme('light', document)).toBe('light');

    // System mode with YouTube dark attribute
    document.documentElement.setAttribute('dark', '');
    expect(resolveHostTheme('system', document)).toBe('dark');

    // System mode with light prefers-color-scheme and no dark attr / Dark Reader
    document.documentElement.removeAttribute('dark');
    const origMatchMedia = window.matchMedia;
    window.matchMedia = jest.fn().mockReturnValue({ matches: true });
    expect(resolveHostTheme('system', document)).toBe('light');

    // Dark Reader active overrides light OS preference to dark
    const drStyle = document.createElement('style');
    drStyle.className = 'darkreader';
    document.head.appendChild(drStyle);
    expect(resolveHostTheme('system', document)).toBe('dark');
    drStyle.remove();

    // Attach with syncTheme: true & live attribute change on <html>
    const root = document.createElement('div');
    document.body.appendChild(root);
    DarkReaderShield.attach(root, { syncTheme: true, uiTheme: 'system' });
    expect(root.getAttribute('data-ys-theme')).toBe('light');

    document.documentElement.setAttribute('dark', '');
    await flushMicrotasks();
    expect(root.getAttribute('data-ys-theme')).toBe('dark');

    DarkReaderShield.setUiTheme('light');
    expect(root.getAttribute('data-ys-theme')).toBe('light');

    DarkReaderShield.detach(root);
    window.matchMedia = origMatchMedia;
  });
});
