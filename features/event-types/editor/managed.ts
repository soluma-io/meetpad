import { type SectionKey, sectionOfField } from "./sections";

/**
 * A managed copy's locked settings in the editor (pure): which team's template locks them, and which
 * of the form's fields they are. The server puts a locked value back whatever is sent
 * (features/teams/managed.ts); here each one's control is drawn off with its reason.
 */
export type Locks = { team: string; keys: readonly string[] };

/** Whether a section shows any of the locked settings: then it says once who can change them. */
export const locksSection = (locks: Locks | undefined, section: SectionKey | null) =>
  Boolean(locks?.keys.some((key) => sectionOfField(key) === section));

/** The id of the one reason a section gives for its locked settings. */
export const lockReasonId = (section: SectionKey) => `${section}-locked`;

/** What a locked setting's control carries; nothing for one that works. It goes last, over the control's own. */
export type LockProps = { disabled?: true; "data-locked"?: ""; "aria-invalid"?: undefined; "aria-describedby"?: string };

/** `hintId`: the line the control is described by besides. */
export function lockPropsFor(locks: Locks | undefined, key: string, hintId?: string): LockProps {
  const section = sectionOfField(key);
  if (!section || !locks?.keys.includes(key)) return {};
  return {
    disabled: true,
    "data-locked": "",
    "aria-invalid": undefined,
    "aria-describedby": [hintId, lockReasonId(section)].filter(Boolean).join(" "),
  };
}

/** A change to the form without its locked settings: they never count as changed. */
export function withoutLocked<T extends object>(patch: T, locks: Locks | undefined): T {
  if (!locks) return patch;
  return Object.fromEntries(Object.entries(patch).filter(([key]) => !locks.keys.includes(key))) as T;
}
