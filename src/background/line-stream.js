/**
 * D24: subtitle lines out of a JSON answer that is still being written (Decision 44).
 * The complete answer is still parsed and verified as before; this only finds the lines
 * that can already be shown.
 */
import {
  anchorsMatch,
  detectForeignScriptLines,
  extractSourceAnchor,
  normalizeAnchorText,
} from './translator-prompts.js';

/**
 * Feed it the answer piece by piece; it calls onObject for every JSON object as soon as its
 * closing brace has arrived, wherever the pieces are cut.
 * @param {(object: object) => void} onObject
 * @returns {(chunk: string) => void}
 */
export function createJsonObjectScanner(onObject) {
  const starts = [];
  let text = '';
  let position = 0;
  let inString = false;
  let escaped = false;

  return (chunk) => {
    text += chunk;
    for (; position < text.length; position++) {
      const char = text[position];
      if (escaped) escaped = false;
      else if (inString) {
        if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') starts.push(position);
      else if (char === '}' && starts.length) {
        const source = text.slice(starts.pop(), position + 1);
        try {
          onObject(JSON.parse(source));
        } catch {
          /* not JSON: the final parser deals with it */
        }
      }
    }
  };
}

/**
 * Report the lines of one batch request that can be shown before the answer is complete.
 * A line counts only when its number and its echoed source anchor point to the same
 * subtitle, so a shifted answer never puts a line in the wrong place.
 * @param {Array<{text: string}>} segments the lines sent with this request
 * @param {{tgt: string, sourceAnchorLock: boolean, onLine: (segment: object, text: string) => void}} options
 * @returns {(chunk: string) => void}
 */
export function createLineStream(segments, { tgt, sourceAnchorLock, onLine }) {
  let expected = 0;
  return createJsonObjectScanner((item) => {
    const index = Number(item.n);
    const text = typeof item.t === 'string' ? item.t.trim() : '';
    const segment = Number.isInteger(index) ? segments[index] : null;
    if (!segment || !text) return;
    if (sourceAnchorLock) {
      const anchor = normalizeAnchorText(typeof item.a === 'string' ? item.a : '');
      const source = normalizeAnchorText(extractSourceAnchor(segment.text));
      if (!anchorsMatch(anchor, source)) return;
    } else if (index !== expected++) {
      return; // without anchors only an unbroken count is trusted
    }
    if (detectForeignScriptLines([text], tgt).length) return; // it will be translated again
    onLine(segment, text);
  });
}
