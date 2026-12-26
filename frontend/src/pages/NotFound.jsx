import { Link } from "react-router-dom";
import PageTitle from "../components/PageTitle";
import useTitle from "../services/useTitle";

export default function NotFound({ what = "page" }) {
  useTitle("Not found");
  return (
    <div className="wrap">
      <div className="notice">
        <PageTitle>We can't find that {what}</PageTitle>
        <p className="muted">The link may be wrong, or it may have been removed.</p>
        <Link to="/">See all incidents</Link>
      </div>
    </div>
  );
}
