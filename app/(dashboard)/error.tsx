"use client";

import { ErrorNotice } from "@/components/error-notice";

/** A page of the app that fails to load: the sidebar and the top bar stay, so the person can go elsewhere. */
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return <ErrorNotice frame="shell" retry={retry} />;
}
