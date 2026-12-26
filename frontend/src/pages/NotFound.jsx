import { Link } from "react-router-dom";
import useTitle from "../services/useTitle";

export default function NotFound({ what = "page" }) {
  useTitle("Not found");
  return (
    <div className="wrap notice">
      <h1>We can't find that {what}</h1>
      <p className="muted">The link may be wrong, or it may have been removed.</p>
      <Link to="/">See all incidents</Link>
    </div>
  );
}
