import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';
import { PANEL_ORDER_POPUP_KEY, PANEL_COLLAPSED_KEY } from '../../src/shared/constants.js';
import {
  HOLD_DELAY_MS,
  PROGRESS_SHOW_DELAY_MS,
  normalizeSectionOrder,
  applySectionOrder,
  initSectionReorder,
} from '../../src/shared/section-reorder.js';

function createPointerEvent(type, { clientX = 0, clientY = 0, button = 0, pointerId = 1 } = {}) {
  const evt = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(evt, {
    clientX: { value: clientX },
    clientY: { value: clientY },
    button: { value: button },
    pointerId: { value: pointerId },
  });
  return evt;
}

function buildContainer(ids = ['a', 'b', 'c']) {
  const host = document.createElement('div');
  ids.forEach((id, idx) => {
    const sec = document.createElement('section');
    sec.dataset.ysSection = id;
    sec.getBoundingClientRect = () => ({
      top: idx * 100,
      bottom: (idx + 1) * 100,
      height: 100,
      left: 0,
      right: 360,
      width: 360,
    });

    const header = document.createElement('div');
    header.className = 'ys-section-header';
    header.tabIndex = 0;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.ysCollapseToggle = 'true';
    btn.setAttribute('aria-expanded', 'true');
    header.appendChild(btn);

    const body = document.createElement('div');
    body.className = 'ys-section-body';
    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    actionBtn.textContent = `Action ${id}`;
    body.appendChild(actionBtn);

    sec.append(header, body);
    host.appendChild(sec);
  });
  document.body.appendChild(host);
  return host;
}

describe('section-reorder (Phase 95)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    chrome.storage.local.store = {};
    document.body.innerHTML = '';
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
    document.body.innerHTML = '';
  });

  test('normalizeSectionOrder drops unknown ids, deduplicates, and appends missing defaults', () => {
    expect(normalizeSectionOrder(['c', 'unknown', 'c', 'a'], ['a', 'b', 'c'])).toEqual([
      'c',
      'a',
      'b',
    ]);
    expect(normalizeSectionOrder(null, ['a', 'b'])).toEqual(['a', 'b']);
  });

  test('requires full 2000ms press-and-hold before entering drag mode and cancels on early release or scroll movement', async () => {
    const host = buildContainer(['a', 'b', 'c']);
    const onOrderChange = jest.fn();
    const ctrl = initSectionReorder(host, {
      surfaceId: 'popup',
      storageKey: PANEL_ORDER_POPUP_KEY,
      defaultOrder: ['a', 'b', 'c'],
      onOrderChange,
    });
    await ctrl.ready;

    const secA = host.querySelector('[data-ys-section="a"]');
    const headerA = secA.querySelector('.ys-section-header');

    // 1. Release before 2000ms cancels cleanly
    headerA.dispatchEvent(createPointerEvent('pointerdown', { clientX: 20, clientY: 20 }));
    jest.advanceTimersByTime(PROGRESS_SHOW_DELAY_MS + 10);
    expect(secA.classList.contains('ys-hold-arming')).toBe(true);
    expect(ctrl.isDragging()).toBe(false);

    jest.advanceTimersByTime(1000);
    document.dispatchEvent(createPointerEvent('pointerup'));
    expect(secA.classList.contains('ys-hold-arming')).toBe(false);
    expect(ctrl.isDragging()).toBe(false);

    // 2. Moving > 8px while arming (scrolling) cancels silently
    headerA.dispatchEvent(createPointerEvent('pointerdown', { clientX: 20, clientY: 20 }));
    jest.advanceTimersByTime(PROGRESS_SHOW_DELAY_MS + 10);
    expect(secA.classList.contains('ys-hold-arming')).toBe(true);
    document.dispatchEvent(createPointerEvent('pointermove', { clientX: 20, clientY: 35 }));
    expect(secA.classList.contains('ys-hold-arming')).toBe(false);
    jest.advanceTimersByTime(HOLD_DELAY_MS);
    expect(ctrl.isDragging()).toBe(false);

    // 3. Pressing an interactive button never arms drag
    const actionBtn = secA.querySelector('.ys-section-body button');
    actionBtn.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }));
    jest.advanceTimersByTime(HOLD_DELAY_MS + 100);
    expect(ctrl.isDragging()).toBe(false);

    // 4. Holding >= 2000ms enters drag mode, moves secA past secC, and saves order on pointerup
    headerA.dispatchEvent(createPointerEvent('pointerdown', { clientX: 20, clientY: 20 }));
    jest.advanceTimersByTime(HOLD_DELAY_MS - 1);
    expect(ctrl.isDragging()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(ctrl.isDragging()).toBe(true);
    expect(secA.classList.contains('ys-section-dragging')).toBe(true);
    expect(host.querySelector('.ys-section-placeholder')).not.toBeNull();

    document.dispatchEvent(createPointerEvent('pointermove', { clientX: 20, clientY: 280 }));
    document.dispatchEvent(createPointerEvent('pointerup'));

    expect(ctrl.isDragging()).toBe(false);
    expect(ctrl.getOrder()).toEqual(['b', 'c', 'a']);
    expect(onOrderChange).toHaveBeenCalledWith(['b', 'c', 'a']);
    expect(chrome.storage.local.store[PANEL_ORDER_POPUP_KEY]).toEqual(['b', 'c', 'a']);

    ctrl.destroy();
  });

  test('supports Alt+ArrowUp/Down keyboard reordering, collapse persistence, and resetOrder()', async () => {
    chrome.storage.local.store[PANEL_ORDER_POPUP_KEY] = ['c', 'a', 'b'];
    const host = buildContainer(['a', 'b', 'c']);
    const onCollapseChange = jest.fn();
    const ctrl = initSectionReorder(host, {
      surfaceId: 'popup',
      storageKey: PANEL_ORDER_POPUP_KEY,
      defaultOrder: ['a', 'b', 'c'],
      defaultCollapsed: { b: true },
      onCollapseChange,
    });
    await ctrl.ready;

    // Restored persisted order & defaultCollapsed
    expect(Array.from(host.children).map((el) => el.dataset.ysSection)).toEqual(['c', 'a', 'b']);
    const secB = host.querySelector('[data-ys-section="b"]');
    expect(secB.classList.contains('is-collapsed')).toBe(true);

    // Alt+ArrowUp moves 'b' from index 2 -> 1
    const headerB = secB.querySelector('.ys-section-header');
    headerB.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowUp',
        altKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
    expect(ctrl.getOrder()).toEqual(['c', 'b', 'a']);

    // Clicking collapse toggle expands 'b' and saves to PANEL_COLLAPSED_KEY
    const toggleBtn = secB.querySelector('[data-ys-collapse-toggle]');
    toggleBtn.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(secB.classList.contains('is-collapsed')).toBe(false);
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
    expect(onCollapseChange).toHaveBeenCalledWith('b', false);
    expect(chrome.storage.local.store[PANEL_COLLAPSED_KEY]).toEqual({ popup: { b: false } });

    // resetOrder restores defaultOrder
    const restored = await ctrl.resetOrder();
    expect(restored).toEqual(['a', 'b', 'c']);
    expect(Array.from(host.children).map((el) => el.dataset.ysSection)).toEqual(['a', 'b', 'c']);

    // applySectionOrder direct smoke check
    applySectionOrder(host, ['b', 'a', 'c']);
    expect(Array.from(host.children).map((el) => el.dataset.ysSection)).toEqual(['b', 'a', 'c']);

    // Programmatic moveSection, setCollapsed, wheel cancel, and pointercancel during drag
    expect(ctrl.moveSection('a', 1)).toBe(true);
    expect(ctrl.moveSection('nonexistent', 1)).toBe(false);
    await ctrl.setCollapsed('a', true);
    expect(host.querySelector('[data-ys-section="a"]').classList.contains('is-collapsed')).toBe(
      true
    );

    const headerA = host.querySelector('[data-ys-section="a"] .ys-section-header');
    headerA.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }));
    host.dispatchEvent(new Event('wheel', { bubbles: true }));
    jest.advanceTimersByTime(HOLD_DELAY_MS + 10);
    expect(ctrl.isDragging()).toBe(false);

    headerA.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }));
    jest.advanceTimersByTime(HOLD_DELAY_MS + 10);
    expect(ctrl.isDragging()).toBe(true);
    document.dispatchEvent(createPointerEvent('pointercancel'));
    expect(ctrl.isDragging()).toBe(false);

    ctrl.destroy();
  });
});
