import { NotFoundNotice, notFoundMetadata } from "@/components/not-found-notice";

export const generateMetadata = notFoundMetadata;

/** A booking page, booking, person, team or form that is not there (or not this visitor's to see). */
export default function NotFound() {
  return <NotFoundNotice frame="public" />;
}
