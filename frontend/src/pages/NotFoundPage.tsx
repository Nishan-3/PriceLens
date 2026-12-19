import { Link } from "react-router-dom";
import { EmptyState } from "../components/States";

export default function NotFoundPage() {
  return (
    <div className="page" style={{ paddingTop: "var(--space-12)" }}>
      <EmptyState title="Page not found" asPageHeading>
        <p>
          The page you're looking for doesn't exist. <Link to="/">Go to the PriceLens home page</Link>.
        </p>
      </EmptyState>
    </div>
  );
}
