import { EmptyState } from "../components/ui";
import { useDocumentTitle } from "../lib/hooks";
import { Link } from "../lib/router";

export function NotFound({ what = "page" }: { what?: string }) {
  useDocumentTitle("Not found");
  return (
    <div className="notfound">
      <EmptyState
        title={`That ${what} doesn't exist`}
        action={
          <Link to="/" className="btn btn-secondary">
            <span>Back to overview</span>
          </Link>
        }
      >
        It may have been deleted, or the link is wrong.
      </EmptyState>
    </div>
  );
}
