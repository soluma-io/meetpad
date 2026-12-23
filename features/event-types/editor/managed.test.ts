import { describe, expect, it } from "vitest";
import { lockedKeys } from "@/features/teams/managed";
import { LOCKABLE_FIELDS } from "@/features/teams/schemas";
import { lockPropsFor, locksSection, withoutLocked } from "./managed";
import { sectionOfField } from "./sections";

const locksOf = (fields: string[]) => ({ team: "Field Crew", keys: [...lockedKeys(fields)] });

describe("a managed copy's locked settings", () => {
  it("are named on each section that shows one, Basics always for the URL", () => {
    expect(locksSection(locksOf([]), "basics")).toBe(true);
    expect(locksSection(locksOf([]), "limits")).toBe(false);
    // A group spread over sections is named on each of them.
    for (const section of ["confirmation", "appearance", "reschedule", "privacy"] as const) expect(locksSection(locksOf(["policies"]), section)).toBe(true);
    expect(locksSection(locksOf(["policies"]), "webhooks")).toBe(false);
    expect(locksSection(locksOf(["policies"]), null)).toBe(false);
    expect(locksSection(undefined, "basics")).toBe(false);
  });

  it("each belong to a section, so none goes without its reason", () => {
    const keys = [...lockedKeys(Object.keys(LOCKABLE_FIELDS))];
    expect(keys.filter((key) => sectionOfField(key) === null)).toEqual([]);
  });

  it("turn their control off, described by the hint it had and the section's reason", () => {
    const locks = locksOf(["durations"]);
    expect(lockPropsFor(locks, "durationMinutes")).toMatchObject({ disabled: true, "data-locked": "", "aria-describedby": "basics-locked" });
    expect(lockPropsFor(locks, "slotIntervalMinutes", "interval-hint")).toMatchObject({ "aria-describedby": "interval-hint limits-locked" });
    expect(lockPropsFor(locks, "title")).toEqual({});
    expect(lockPropsFor(undefined, "durationMinutes")).toEqual({});
  });

  it("never count as changed", () => {
    const locks = locksOf(["durations"]);
    expect(withoutLocked({ title: "Mine", slug: "mine", durationMinutes: 90 }, locks)).toEqual({ title: "Mine" });
    expect(withoutLocked({ title: "Mine", slug: "mine" }, undefined)).toEqual({ title: "Mine", slug: "mine" });
  });
});
