/**
 * dark-reader-shield.js — Dark Reader & Host-Theme Resilience Shield (Phase 95).
 *
 * Keeps YouSub's Light-DOM in-page surfaces (`#yousub-overlay`, `#yousub-mobile-fab-root`)
 * crisp and legible across:
 *   1. Dark Reader Filter / Filter+ modes (ancestor-aware `.yousub-dr-counter-invert`)
 *   2. Dark Reader Dynamic mode (strips hijacked `data-darkreader-inline-*` attributes)
 *   3. Normal YouTube Dark / Light modes (syncs `data-ys-theme` when `uiTheme === 'system'`)
 */

const DR_INLINE_ATTRS = Object.freeze([
  'data-darkreader-inline-color',
  'data-darkreader-inline-bgcolor',
  'data-darkreader-inline-bgimage',
  'data-darkreader-inline-border',
  'data-darkreader-inline-border-top',
  'data-darkreader-inline-border-right',
  'data-darkreader-inline-border-bottom',
  'data-darkreader-inline-border-left',
  'data-darkreader-inline-boxshadow',
  'data-darkreader-inline-fill',
  'data-darkreader-inline-stroke',
  'data-darkreader-inline-outline',
]);

const DR_COUNTER_INVERT_CLASS = 'yousub-dr-counter-invert';

let docObserver = null;
let currentUiTheme = 'dark';
const trackedRoots = new Map(); // rootEl -> { syncTheme: boolean, attrObserver: MutationObserver | null }

export function isDarkReaderFilterActive(doc = document) {
  const html = doc?.documentElement;
  if (!html) return false;
  const mode = String(html.getAttribute('data-darkreader-mode') || '').toLowerCase();
  if (mode === 'filter' || mode === 'filter+') return true;
  if (mode === 'dynamic') return false;

  try {
    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
    if (win && typeof win.getComputedStyle === 'function') {
      const filter = win.getComputedStyle(html)?.filter || '';
      if (/invert\(/i.test(filter)) return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

export function isDarkReaderDynamicActive(doc = document) {
  const html = doc?.documentElement;
  if (!html) return false;
  const mode = String(html.getAttribute('data-darkreader-mode') || '').toLowerCase();
  if (mode === 'dynamic') return true;
  if (doc.querySelector?.('style.darkreader')) return true;
  return false;
}

export function hasInvertedAncestor(el, doc = document) {
  if (!el || !doc) return false;
  const html = doc.documentElement;
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);
  let node = el.parentElement;
  while (node && node !== html) {
    if (node.classList?.contains(DR_COUNTER_INVERT_CLASS)) return true;
    try {
      const inlineFilter = node.style?.filter || '';
      if (/invert\(/i.test(inlineFilter)) return true;
      if (win && typeof win.getComputedStyle === 'function') {
        const computed = win.getComputedStyle(node)?.filter || '';
        if (/invert\(/i.test(computed)) return true;
      }
    } catch {
      /* ignore */
    }
    node = node.parentElement;
  }
  return false;
}

export function stripDarkReaderInlineAttrs(rootEl) {
  if (!rootEl) return 0;
  let stripped = 0;

  const cleanNode = (node) => {
    if (!node || typeof node.removeAttribute !== 'function') return;
    for (const attr of DR_INLINE_ATTRS) {
      if (node.hasAttribute(attr)) {
        node.removeAttribute(attr);
        stripped++;
      }
    }
  };

  cleanNode(rootEl);
  if (typeof rootEl.querySelectorAll === 'function') {
    const selector = DR_INLINE_ATTRS.map((a) => `[${a}]`).join(',');
    const nodes = rootEl.querySelectorAll(selector);
    for (let i = 0; i < nodes.length; i++) {
      cleanNode(nodes[i]);
    }
  }
  return stripped;
}

export function resolveHostTheme(uiTheme = 'dark', doc = document) {
  if (uiTheme === 'dark' || uiTheme === 'light') return uiTheme;
  const html = doc?.documentElement;
  if (html) {
    if (html.hasAttribute('dark')) return 'dark';
    const drScheme = String(html.getAttribute('data-darkreader-scheme') || '').toLowerCase();
    if (drScheme === 'dark') return 'dark';
    if (drScheme === 'light') return 'light';
    if (isDarkReaderFilterActive(doc) || isDarkReaderDynamicActive(doc)) return 'dark';
  }
  const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null);
  try {
    if (win && typeof win.matchMedia === 'function') {
      return win.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
  } catch {
    /* ignore */
  }
  return 'dark';
}

function syncRoot(rootEl, entry) {
  if (!rootEl) return;
  const doc = rootEl.ownerDocument || document;
  const filterActive = isDarkReaderFilterActive(doc);
  const shouldCounterInvert = filterActive && !hasInvertedAncestor(rootEl, doc);
  rootEl.classList.toggle(DR_COUNTER_INVERT_CLASS, shouldCounterInvert);

  if (isDarkReaderDynamicActive(doc)) {
    stripDarkReaderInlineAttrs(rootEl);
  }

  if (entry?.syncTheme) {
    const resolved = resolveHostTheme(currentUiTheme, doc);
    rootEl.setAttribute('data-ys-theme', resolved);
  }
}

function ensureDocObserver(doc) {
  if (docObserver || !doc?.documentElement || typeof MutationObserver === 'undefined') return;
  docObserver = new MutationObserver(() => {
    DarkReaderShield.refresh();
  });
  docObserver.observe(doc.documentElement, {
    attributes: true,
    attributeFilter: ['data-darkreader-mode', 'data-darkreader-scheme', 'dark', 'style'],
  });
}

function disconnectDocObserverIfIdle() {
  if (trackedRoots.size === 0 && docObserver) {
    docObserver.disconnect();
    docObserver = null;
  }
}

export const DarkReaderShield = {
  attach(rootEl, { syncTheme = false, uiTheme } = {}) {
    if (!rootEl) return;
    if (uiTheme !== undefined) {
      currentUiTheme = uiTheme;
    }

    const existing = trackedRoots.get(rootEl);
    if (existing) {
      existing.syncTheme = Boolean(syncTheme);
      syncRoot(rootEl, existing);
      return;
    }

    let attrObserver = null;
    if (typeof MutationObserver !== 'undefined') {
      attrObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.type === 'attributes' && m.target && m.attributeName) {
            if (m.target.hasAttribute?.(m.attributeName)) {
              m.target.removeAttribute(m.attributeName);
            }
          }
        }
      });
      attrObserver.observe(rootEl, {
        attributes: true,
        subtree: true,
        attributeFilter: [...DR_INLINE_ATTRS],
      });
    }

    const entry = { syncTheme: Boolean(syncTheme), attrObserver };
    trackedRoots.set(rootEl, entry);
    ensureDocObserver(rootEl.ownerDocument || document);
    syncRoot(rootEl, entry);
  },

  detach(rootEl) {
    if (!rootEl) return;
    const entry = trackedRoots.get(rootEl);
    if (entry) {
      if (entry.attrObserver) entry.attrObserver.disconnect();
      trackedRoots.delete(rootEl);
    }
    rootEl.classList?.remove(DR_COUNTER_INVERT_CLASS);
    disconnectDocObserverIfIdle();
  },

  setUiTheme(uiTheme) {
    currentUiTheme = uiTheme || 'dark';
    this.refresh();
  },

  refresh() {
    for (const [rootEl, entry] of trackedRoots.entries()) {
      syncRoot(rootEl, entry);
    }
  },

  destroy() {
    for (const [rootEl, entry] of trackedRoots.entries()) {
      if (entry.attrObserver) entry.attrObserver.disconnect();
      rootEl.classList?.remove(DR_COUNTER_INVERT_CLASS);
    }
    trackedRoots.clear();
    if (docObserver) {
      docObserver.disconnect();
      docObserver = null;
    }
    currentUiTheme = 'dark';
  },
};

if (typeof window !== 'undefined') {
  window.YouSub = window.YouSub || {};
  window.YouSub.DarkReaderShield = DarkReaderShield;
}
