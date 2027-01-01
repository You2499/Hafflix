import { afterEach, expect, it, vi } from "vitest";
import { getProbedBandwidth, getRecentBandwidth, probeTitleBandwidth,
  resetRecentBandwidthForTesting, saveRecentBandwidth } from "../network-probe";

afterEach(() => {
  resetRecentBandwidthForTesting();
  vi.unstubAllGlobals();
});

it("invalidates a throughput estimate after moving to a different network", () => {
  vi.stubGlobal("navigator", { connection: { type: "wifi", effectiveType: "4g" } });
  saveRecentBandwidth(100_000_000);
  expect(getRecentBandwidth()).toBe(100_000_000);
  vi.stubGlobal("navigator", { connection: { type: "cellular", effectiveType: "3g" } });
  expect(getRecentBandwidth()).toBeNull();
});

it("shares one bounded range request and discards a server's full response", async () => {
  const cancel = vi.fn();
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ masterManifestUrl: "/media/a/master.m3u8" }))
    .mockResolvedValueOnce(new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=15000000\nvideo.m3u8"))
    .mockResolvedValueOnce(new Response("#EXTM3U\nseg.m4s"))
    .mockResolvedValueOnce({ status: 200, headers: new Headers(), body: { cancel } });
  vi.stubGlobal("fetch", fetchMock);
  await Promise.all([probeTitleBandwidth("a", "ticket"), probeTitleBandwidth("a", "ticket")]);
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(fetchMock.mock.calls[3][1].headers.Range).toBe("bytes=0-524287");
  expect(cancel).toHaveBeenCalledOnce();
  expect(getProbedBandwidth("a")).toBeNull();
});
