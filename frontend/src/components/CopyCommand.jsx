import { useState } from "react";
import { announce } from "../services/announce";

export default function CopyCommand({ command }) {
  const [state, setState] = useState("Copy");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setState("Copied");
      announce("Command copied");
    } catch {
      setState("Select it to copy");
      announce("Couldn't copy. Select the command instead.");
    }
    setTimeout(() => setState("Copy"), 2500);
  };
  return (
    <div className="command">
      <code>{command}</code>
      <button type="button" className="button" onClick={copy}>{state}</button>
    </div>
  );
}
