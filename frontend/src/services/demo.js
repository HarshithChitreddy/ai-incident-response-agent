import { createContext, useContext } from "react";

// True on the public demo, where visitors share one database
export const DemoContext = createContext(false);
export const useDemo = () => useContext(DemoContext);
