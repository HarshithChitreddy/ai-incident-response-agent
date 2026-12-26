export default function Offline({ error }) {
  if (!error) return null;
  return (
    <div className="offline" role="status">
      Can't reach the server. What you see may be out of date. Trying again…
    </div>
  );
}
