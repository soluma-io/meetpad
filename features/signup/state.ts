/** What the sign-up host's forms show after a submit (ADR-0024); texts are already in the visitor's language. */
export type FormState = {
  error?: string;
  notice?: string;
  fieldErrors?: Partial<Record<"email" | "code" | "name" | "organization" | "slug" | "address", string>>;
  values?: Partial<Record<"email" | "name" | "organization" | "slug" | "address", string>>;
};

/** The address field while typing; "unknown" says nothing, and creating decides. */
export type SlugState = "free" | "taken" | "short" | "invalid" | "reserved" | "unknown";
