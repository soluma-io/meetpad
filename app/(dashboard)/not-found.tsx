import { NotFoundNotice, notFoundMetadata } from "@/components/not-found-notice";

export const generateMetadata = notFoundMetadata;

/** Inside the app: something that is gone or not this person's, with the sidebar and the top bar still there. */
export default function NotFound() {
  return <NotFoundNotice frame="shell" />;
}
