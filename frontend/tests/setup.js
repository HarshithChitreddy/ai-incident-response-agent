import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom has no layout, scrolling or modal dialogs
globalThis.ResizeObserver = class {
  constructor(callback) { this.callback = callback; }
  observe() { this.callback([{ contentRect: { width: 900 } }]); }
  disconnect() {}
};
window.scrollTo = () => {};
Element.prototype.scrollIntoView = () => {};
HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
HTMLDialogElement.prototype.close = function close() { this.open = false; };

afterEach(cleanup);
