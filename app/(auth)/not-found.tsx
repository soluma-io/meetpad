import { NotFoundNotice, notFoundMetadata } from "@/components/not-found-notice";

export const generateMetadata = notFoundMetadata;

/** Inside the sign-in frame: the sign-up site's pages asked for on an organization's host. */
export default function NotFound() {
  return <NotFoundNotice frame="card" />;
}
