import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import usePolling from "../src/services/usePolling";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });
const wait = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));

it("stops once the data is final", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce("running").mockResolvedValue("done");
  renderHook(() => usePolling(fetcher, [], 1000, (data) => data === "done"));
  await wait(5000);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("keeps the last data through an error, then recovers", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce("one").mockRejectedValueOnce(new Error("down")).mockResolvedValue("two");
  const { result } = renderHook(() => usePolling(fetcher, [], 1000));
  await wait(0);
  await wait(1000);
  expect(result.current).toMatchObject({ data: "one", error: { message: "down" } });
  await wait(1000);
  expect(result.current).toEqual({ data: "two", error: null });
});

it("pauses in a background tab and never runs two loops", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const fetcher = vi.fn().mockResolvedValue("x");
  renderHook(() => usePolling(fetcher, [], 1000));
  await wait(0);
  hidden.mockReturnValue(true);
  await wait(5000);
  expect(fetcher).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  document.dispatchEvent(new Event("visibilitychange"));
  await wait(0);
  expect(fetcher).toHaveBeenCalledTimes(2);
  await wait(1000);
  expect(fetcher).toHaveBeenCalledTimes(3);
});
