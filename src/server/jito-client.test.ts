import { describe, expect, it, vi } from "vitest";

import { JitoClient, JitoSubmissionError } from "./jito-client.js";

describe("JitoClient", () => {
  it("submits base64 transaction bytes through the low-latency endpoint", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: "test-signature"
    }), { status: 200 }));
    const client = new JitoClient("https://mainnet.block-engine.jito.wtf/api/v1/transactions", fetcher);

    await expect(client.sendTransaction(Uint8Array.from([1, 2, 3]))).resolves.toBe("test-signature");

    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://mainnet.block-engine.jito.wtf/api/v1/transactions");
    expect(JSON.parse(String(init.body))).toMatchObject({
      method: "sendTransaction",
      params: ["AQID", { encoding: "base64" }]
    });
  });

  it("submits an ordered two-transaction bundle", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: "bundle-id"
    }), { status: 200 }));
    const client = new JitoClient("https://mainnet.block-engine.jito.wtf/api/v1/transactions", fetcher);

    await expect(client.sendBundle([Uint8Array.from([1]), Uint8Array.from([2])])).resolves.toBe("bundle-id");
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://mainnet.block-engine.jito.wtf/api/v1/bundles");
    expect(JSON.parse(String(init.body))).toMatchObject({ method: "sendBundle", params: [["AQ==", "Ag=="], { encoding: "base64" }] });
  });

  it("fetches a random validated tip account and the 95th percentile tip floor", async () => {
    const account = "11111111111111111111111111111111";
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: [account] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ landed_tips_95th_percentile: 0.0042 }]), { status: 200 }));
    const client = new JitoClient("https://mainnet.block-engine.jito.wtf/api/v1/transactions", fetcher, () => 0);

    await expect(client.tipAccount()).resolves.toBe(account);
    await expect(client.tipFloorSol()).resolves.toBe("0.0042");
  });

  it("normalizes HTTP and JSON-RPC failures", async () => {
    const http = new JitoClient(
      "https://mainnet.block-engine.jito.wtf/api/v1/transactions",
      vi.fn().mockResolvedValue(new Response("unavailable", { status: 503 }))
    );
    await expect(http.sendTransaction(Uint8Array.from([1]))).rejects.toBeInstanceOf(JitoSubmissionError);

    const rpc = new JitoClient(
      "https://mainnet.block-engine.jito.wtf/api/v1/transactions",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: -32000, message: "rejected" } }), { status: 200 }))
    );
    await expect(rpc.sendTransaction(Uint8Array.from([1]))).rejects.toMatchObject({ code: "JITO_SUBMISSION_FAILED" });
  });
});
