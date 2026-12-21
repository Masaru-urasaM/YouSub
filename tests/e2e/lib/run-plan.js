/**
 * Which scenarios a run executes, and in what order.
 *
 * `--repeat <id>=<count>` runs one selected scenario several times in the same browser
 * session (used to measure an intermittent failure such as D19). Later runs get a
 * `-r<k>` suffix so their artifacts do not overwrite the first run's.
 */

export const MAX_REPEAT = 50;

/** Parses `<scenario id>=<count>`; throws a readable error for anything else. */
export function parseRepeatSpec(text) {
  const match = /^([a-z0-9-]+)=(\d+)$/.exec(String(text || '').trim());
  if (!match) throw new Error(`--repeat expects <scenario id>=<count>, got "${text}"`);
  const count = Number(match[2]);
  if (count < 1 || count > MAX_REPEAT) {
    throw new Error(`--repeat count must be 1-${MAX_REPEAT}, got ${count}`);
  }
  return { id: match[1], count };
}

/**
 * @param {Array<{id: string}>} selected scenarios in run order
 * @param {{id: string, count: number}|null} repeat
 * @returns {Array<{scenario: object, label: string}>}
 */
export function expandScenarioPlan(selected, repeat = null) {
  if (repeat && !selected.some((s) => s.id === repeat.id)) {
    throw new Error(`--repeat names "${repeat.id}", which is not among the selected scenarios`);
  }
  const plan = [];
  for (const scenario of selected) {
    const times = repeat && repeat.id === scenario.id ? repeat.count : 1;
    for (let k = 1; k <= times; k += 1) {
      plan.push({ scenario, label: k === 1 ? scenario.id : `${scenario.id}-r${k}` });
    }
  }
  return plan;
}
