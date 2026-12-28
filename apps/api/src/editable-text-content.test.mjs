import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createEditableTextStream } from "./editable-text-content.ts";

const streamFromChunks = (chunks) => new ReadableStream({
  start(controller) {
    for (const chunk of chunks) controller.enqueue(chunk);
    controller.close();
  },
});

describe("editable text streams", () => {
  test("validates split UTF-8 and hashes the original bytes in one pass", async () => {
    const bytes = new TextEncoder().encode("甲🙂乙");
    const expectedHash = createHash("sha256").update(bytes).digest("hex");
    const { stream, result } = createEditableTextStream(streamFromChunks([
      bytes.slice(0, 2),
      bytes.slice(2, 5),
      bytes.slice(5),
    ]), { expectedByteSize: bytes.byteLength });

    expect(new Uint8Array(await new Response(stream).arrayBuffer())).toEqual(bytes);
    expect(await result).toEqual({
      status: "ok",
      sha256: expectedHash,
      byteSize: bytes.byteLength,
    });
  });

  test("rejects NUL bytes, invalid UTF-8, over-limit bodies, and length mismatches", async () => {
    const cases = [
      { chunks: [Uint8Array.of(65, 0, 66)], options: {}, code: "editable_text_binary", status: 415 },
      { chunks: [Uint8Array.of(0xe4), Uint8Array.of(0xbd)], options: {}, code: "editable_text_binary", status: 415 },
      { chunks: [Uint8Array.of(1, 2, 3, 4, 5)], options: { maxBytes: 4 }, code: "editable_text_too_large", status: 413 },
      { chunks: [Uint8Array.of(1, 2, 3)], options: { expectedByteSize: 4 }, code: "content_length_mismatch", status: 400 },
    ];

    for (const item of cases) {
      const { stream, result } = createEditableTextStream(streamFromChunks(item.chunks), item.options);
      await expect(new Response(stream).arrayBuffer()).rejects.toMatchObject({
        code: item.code,
        status: item.status,
      });
      await expect(result).resolves.toMatchObject({
        status: "invalid",
        error: { code: item.code, status: item.status },
      });
    }
  });
});
