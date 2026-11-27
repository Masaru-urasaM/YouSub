import { describe, test, expect } from '@jest/globals';
import { ICON_NAMES, createIcon, setButtonIcon } from '../../src/shared/ui-icons.js';

describe('ui-icons (Phase 95)', () => {
  test('renders every registered icon using SVG namespace without innerHTML', () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(25);
    for (const name of ICON_NAMES) {
      const svg = createIcon(name, { size: 18, className: 'custom-cls', strokeWidth: 1.5 });
      expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
      expect(svg.tagName.toLowerCase()).toBe('svg');
      expect(svg.getAttribute('width')).toBe('18');
      expect(svg.getAttribute('height')).toBe('18');
      expect(svg.getAttribute('stroke-width')).toBe('1.5');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.getAttribute('class')).toBe('ys-icon custom-cls');
      expect(svg.children.length).toBeGreaterThan(0);
    }
  });

  test('falls back safely to info icon when unknown icon name is requested', () => {
    const svg = createIcon('nonexistent_icon_xyz');
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg.children.length).toBe(3); // circle + 2 lines
  });

  test('setButtonIcon replaces children with icon only or icon + label span', () => {
    const btn = document.createElement('button');
    btn.textContent = 'Old';

    setButtonIcon(btn, 'settings', { size: 14 });
    expect(btn.children.length).toBe(1);
    expect(btn.firstElementChild.tagName.toLowerCase()).toBe('svg');

    setButtonIcon(btn, 'play', { size: 16, label: 'Start' });
    expect(btn.children.length).toBe(2);
    expect(btn.children[0].tagName.toLowerCase()).toBe('svg');
    expect(btn.children[1].tagName.toLowerCase()).toBe('span');
    expect(btn.children[1].textContent).toBe('Start');

    // Null guard
    expect(() => setButtonIcon(null, 'play')).not.toThrow();
  });
});
