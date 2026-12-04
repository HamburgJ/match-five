/**
 * Match Five's live split, through burgerfun.ca's bootstrap (`window.burgerfunVariant`, injected
 * by the site's postbuild from scripts/posthog-id.mjs). The bootstrap picks an arm once per browser,
 * remembers it, and puts it on every PostHog event as `variant_match_five_first_minute`. Without it
 * (the dev server, any other host) everyone gets the control unless
 * `?bf_variant=match_five_first_minute:new` forces the new arm.
 *
 * `match_five_first_minute` (burgerfun docs/LEDGER.md L86, 2026-12-04):
 *   control: the board as it was: modal tutorial, completion modal over the board.
 *   new:     the board fills the window and shows the rows still to come; word tiles press, lift and
 *            snap; the level 1 tutorial is a line on the board that follows what the player does;
 *            a finished level stays on screen, all green, with an inline card for the next level;
 *            Play Now opens the first unfinished level; tiles and headings work from the keyboard.
 * Turning `new` off is weights [1, 0] below. Saves are the same in both arms.
 */
declare global {
  interface Window {
    burgerfunVariant?: (name: string, variants: readonly string[], weights?: readonly number[]) => string;
  }
}

const FIRST_MINUTE = 'match_five_first_minute';
const FIRST_MINUTE_ARMS = ['control', 'new'] as const;
const FIRST_MINUTE_WEIGHTS = [1, 1];

export type FirstMinuteArm = (typeof FIRST_MINUTE_ARMS)[number];

let chosen: FirstMinuteArm | null = null;

/** This browser's arm. Called once at boot (index.tsx) so every event carries it. */
export function firstMinuteArm(): FirstMinuteArm {
  if (chosen !== null) return chosen;
  let arm: string = FIRST_MINUTE_ARMS[0];
  try {
    const picked = typeof window !== 'undefined' ? window.burgerfunVariant?.(FIRST_MINUTE, FIRST_MINUTE_ARMS, FIRST_MINUTE_WEIGHTS) : undefined;
    if (picked !== undefined) {
      arm = picked;
    } else if (typeof window !== 'undefined') {
      const forced = new RegExp(`[?&]bf_variant=${FIRST_MINUTE}:([a-z0-9_-]+)(&|$)`).exec(window.location.search)?.[1];
      if (forced) arm = forced;
    }
  } catch {
    // A game never waits on this or breaks on it.
  }
  chosen = (FIRST_MINUTE_ARMS as readonly string[]).includes(arm) ? (arm as FirstMinuteArm) : 'control';
  return chosen;
}
