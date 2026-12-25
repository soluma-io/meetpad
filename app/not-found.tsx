import { NotFoundNotice, notFoundMetadata } from "@/components/not-found-notice";
import { SourceFooter } from "@/components/source-footer";

export const generateMetadata = notFoundMetadata;

/**
 * An address no page answers (any group's not-found.tsx covers its own pages' notFound()). Only the root
 * layout is around it, so it brings the footer the public pages have.
 */
export default function NotFound() {
  return (
    <>
      {/* Its metadata names the tab: the notice's own <title> would be a second one. */}
      <NotFoundNotice frame="public" titled={false} />
      <SourceFooter />
    </>
  );
}
