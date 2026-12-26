const DAY = { day: "numeric", month: "short", timeZone: "UTC" };
const CLOCK = { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" };

export function clock(iso, seconds = false) {
  return new Date(iso).toLocaleTimeString("en-US", seconds ? { ...CLOCK, second: "2-digit" } : CLOCK);
}

export function dateTime(iso) {
  return `${new Date(iso).toLocaleDateString("en-US", DAY)}, ${clock(iso)} UTC`;
}

export function minutesBetween(startIso, endIso) {
  return Math.max(0, Math.round((new Date(endIso) - new Date(startIso)) / 60000));
}

export function span(minutes) {
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) {
    const rest = minutes % 60;
    return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`;
  }
  return `${Math.round(minutes / 1440)} days`;
}

// How long we've known about an open incident
export function openFor(incident) {
  const minutes = minutesBetween(incident.created_at, new Date());
  return minutes < 1 ? "under 1 min" : span(minutes);
}

export const shortId = (id) => id.slice(0, 8);

export function capitalize(text) {
  return text ? text[0].toUpperCase() + text.slice(1).replaceAll("_", " ") : "";
}

// critical and high get their own color; everything else stays neutral
export function bandClass(severity) {
  return `band-${["critical", "high"].includes(severity) ? severity : "other"}`;
}
