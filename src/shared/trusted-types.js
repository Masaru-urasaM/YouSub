/**
 * trusted-types.js
 * Handles bypass for YouTube's Trusted Types security policy.
 */

import { devLog, devWarn } from './constants.js';

let policy = null;

export const TrustedTypes = {
  /**
   * Initializes the policy. Must be called once.
   */
  init() {
    if (policy) return;

    if (window.trustedTypes && window.trustedTypes.createPolicy) {
      try {
        const rawRules = {
          createHTML: (html) => html, // We trust our own generated HTML
          createScript: (script) => script,
          createScriptURL: (url) => url,
        };
        // Firefox Xray vision requires cloning function-bearing policy options into `window`
        const policyRules =
          typeof globalThis.cloneInto === 'function'
            ? globalThis.cloneInto(rawRules, window, { cloneFunctions: true })
            : rawRules;
        policy = window.trustedTypes.createPolicy('yousub-policy', policyRules);
        devLog('[YouSub] TrustedTypes: Policy created successfully.');
      } catch (e) {
        devWarn('[YouSub] TrustedTypes: Failed to create policy', e.message);
      }
    }
  },

  /**
   * Converts a string to a TrustedHTML object if policy is available.
   * Else returns the input unchanged.
   */
  toSafeHTML(html) {
    if (html === null || html === undefined || typeof html !== 'string') {
      return html;
    }
    if (policy && policy.createHTML) {
      try {
        return policy.createHTML(html);
      } catch (e) {
        devWarn('[YouSub] TrustedTypes: createHTML failed', e.message);
      }
    }
    return html;
  },
};
