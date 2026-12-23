/** Availability's four views, in the order of its tab row: everything that decides when a person can be booked. */
export const AVAILABILITY_VIEWS = [
  { id: "schedules", href: "/availability", label: "schedules" },
  { id: "calendars", href: "/availability/calendars", label: "calendars" },
  { id: "time-off", href: "/availability/time-off", label: "timeOff" },
  { id: "limits", href: "/availability/limits", label: "limits" },
] as const;

export type AvailabilityView = (typeof AVAILABILITY_VIEWS)[number]["id"];
/** A view's name: a key of `availability.views`, and of `shell.commands.views` for the command menu. */
export type AvailabilityViewLabel = (typeof AVAILABILITY_VIEWS)[number]["label"];
