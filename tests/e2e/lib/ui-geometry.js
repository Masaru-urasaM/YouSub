// Geometry helpers for driving a phone screen: convert a DOM rect (CSS px, viewport
// relative) to physical screen pixels for `adb shell input tap`, and read native Android
// UI nodes from a `uiautomator dump`. Pure helpers, unit-tested in
// tests/unit/e2e-harness.test.js.

/**
 * Screen pixel at the center of a DOM rect.
 * Firefox reports where the page viewport sits on the screen through
 * window.mozInnerScreenX / mozInnerScreenY (CSS px), so
 * screen = (cssCenter + innerScreenOffset) * devicePixelRatio.
 * @param {{left:number, top:number, width:number, height:number}} rect
 * @param {{dpr:number, screenX:number, screenY:number}} view
 * @returns {{x:number, y:number}}
 */
export function cssRectToScreen(rect, view) {
  const dpr = Number(view?.dpr) || 1;
  const x = (rect.left + rect.width / 2 + (Number(view?.screenX) || 0)) * dpr;
  const y = (rect.top + rect.height / 2 + (Number(view?.screenY) || 0)) * dpr;
  return { x: Math.round(x), y: Math.round(y) };
}

const XML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };

function decodeXml(value) {
  return String(value || '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (entity) => XML_ENTITIES[entity]);
}

function readAttr(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return match ? decodeXml(match[1]) : '';
}

/**
 * Parse the <node> elements of a uiautomator XML dump.
 * @param {string} xml
 * @returns {Array<{text:string, desc:string, resourceId:string, pkg:string,
 *   clickable:boolean, bounds:{x1:number,y1:number,x2:number,y2:number}|null,
 *   center:{x:number,y:number}|null}>}
 */
export function parseUiNodes(xml) {
  const nodes = [];
  for (const match of String(xml || '').matchAll(/<node\s[^>]*>/g)) {
    const tag = match[0];
    const b = readAttr(tag, 'bounds').match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    const bounds = b ? { x1: +b[1], y1: +b[2], x2: +b[3], y2: +b[4] } : null;
    nodes.push({
      text: readAttr(tag, 'text'),
      desc: readAttr(tag, 'content-desc'),
      resourceId: readAttr(tag, 'resource-id'),
      pkg: readAttr(tag, 'package'),
      clickable: readAttr(tag, 'clickable') === 'true',
      bounds,
      center: bounds
        ? { x: Math.round((bounds.x1 + bounds.x2) / 2), y: Math.round((bounds.y1 + bounds.y2) / 2) }
        : null,
    });
  }
  return nodes;
}

/**
 * First node whose text or content description matches.
 * @param {ReturnType<typeof parseUiNodes>} nodes
 * @param {RegExp} pattern
 * @param {{clickable?: boolean}} [options]
 */
export function findUiNode(nodes, pattern, { clickable } = {}) {
  return (
    nodes.find(
      (n) =>
        (pattern.test(n.text) || pattern.test(n.desc)) &&
        (clickable === undefined || n.clickable === clickable)
    ) || null
  );
}
