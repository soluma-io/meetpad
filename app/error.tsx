"use client";

import { ErrorNotice } from "@/components/error-notice";

/** A layout of the app that fails to load (a page's own failure is its group's error.tsx). */
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return <ErrorNotice frame="public" retry={retry} />;
}
