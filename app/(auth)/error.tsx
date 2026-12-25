"use client";

import { ErrorNotice } from "@/components/error-notice";

/** A sign-in page that fails to load, inside the sign-in frame. */
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return <ErrorNotice frame="card" retry={retry} />;
}
