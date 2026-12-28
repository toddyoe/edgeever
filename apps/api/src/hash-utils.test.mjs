import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { sha256Bytes, sha256Stream } from "./hash-utils.ts";

describe("hash-utils", () => {
  test("sha256Bytes matches the standard SHA-256 vector", async () => {
    const bytes = new TextEncoder().encode("abc");
    expect(await sha256Bytes(bytes)).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  test("sha256Stream hashes multiple streamed chunks", async () => {
    const chunks = [0, 1, 2].map((index) => {
      const chunk = new Uint8Array(64 * 1024 + index);
      chunk.fill(index + 1);
      return chunk;
    });
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const expected = createHash("sha256");
    for (const chunk of chunks) expected.update(chunk);
    expect(await sha256Stream(stream)).toBe(expected.digest("hex"));
  });
});