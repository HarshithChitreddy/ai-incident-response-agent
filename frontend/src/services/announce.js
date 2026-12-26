import { useEffect, useState } from "react";

// One live region for the whole app. Screen readers only announce changes to a
// region that is already on the page, so it can't live inside the content it describes.
let show = () => {};

export const announce = (message) => show(message);

export function useAnnouncement() {
  const [message, setMessage] = useState("");
  useEffect(() => {
    show = setMessage;
    return () => { show = () => {}; };
  }, []);
  return message;
}
