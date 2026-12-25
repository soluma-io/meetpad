"use client";

import { ErrorNotice } from "@/components/error-notice";

/** A public page that fails to load: the footer stays. */
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return <ErrorNotice frame="public" retry={retry} />;
}
