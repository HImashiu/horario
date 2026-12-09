// Corequisites that come along with a course (Química → its lab QUIM1104).
// `S.profile.coreqDone` remembers each "course>corequisite" pair that was already handled, so a lab
// the student removed on purpose is not added again the next time the app opens.
import { S, itemForCode, addToBasket } from '../state/store.js';
import { courseMeta, categoryForCode, routeOf } from '../core/pensum.js';
import { makeCtx, missingCoreqs } from '../core/eligibility.js';
import { fmtCode } from '../core/requirements.js';
import { activePensum, chosenKeys } from './state.js';
import { queueFetch } from './fetch-queue.js';

const pairKey = (code, co) => `${code}>${co}`;
const done = () => (S.profile.coreqDone ||= []);
export const markCoreqDone = (code, co) => { if (!done().includes(pairKey(code, co))) done().push(pairKey(code, co)); };

/** Adds the corequisites of `code` that are not in next semester yet. Returns the codes added. */
export function addCoreqsFor(code, { once = false } = {}) {
  const p = activePensum(); if (!p) return [];
  const ctx = makeCtx(p, routeOf(p, S.profile.route).id, S.profile, chosenKeys());
  const b = ctx.byCode.get(code); if (!b) return [];
  const added = [];
  for (const t of missingCoreqs(ctx, b)) {
    const c = typeof t === 'string' ? t : Array.isArray(t) ? (t.find(x => ctx.byCode.has(x)) || t[0]) : null;
    if (!c || p.external?.[c]?.kind === 'requirement') continue;
    if (itemForCode(c)) { markCoreqDone(code, c); continue; }
    if (once && done().includes(pairKey(code, c))) continue;
    const meta = courseMeta(p, c);
    addToBasket({ code: c, title: meta?.name || fmtCode(c), credits: meta?.credits ?? null, cat: categoryForCode(p, c) || undefined, source: 'coreq' });
    markCoreqDone(code, c);
    added.push(c);
  }
  if (added.length) queueFetch(added);
  return added;
}

/**
 * Courses added before a corequisite was modelled (e.g. Química before its lab) get it once.
 * Returns the codes added; the caller saves and redraws.
 */
export function syncCoreqs() {
  const added = [];
  S.basket.filter(b => b.code).forEach(b => added.push(...addCoreqsFor(b.code, { once: true })));
  return added;
}
