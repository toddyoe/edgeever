import { describe, expect, test } from "bun:test";
import {
  countAssetDeleteBatchItems,
  createAssetDeleteBatchItems,
  runAssetDeleteBatch,
} from "./asset-delete-batch.ts";

describe("asset delete batch", () => {
  test("creates unique queued items and counts each status", () => {
    const items = createAssetDeleteBatchItems(
      [{ id: "res-1" }, { id: "res-2" }, { id: "res-1" }],
      (entry) => entry.id,
    );

    expect(items).toEqual([
      { id: "res-1", entry: { id: "res-1" }, status: "queued" },
      { id: "res-2", entry: { id: "res-2" }, status: "queued" },
    ]);
    expect(countAssetDeleteBatchItems(items)).toEqual({
      queued: 2,
      deleting: 0,
      succeeded: 0,
      failed: 0,
    });
  });

  test("deletes with bounded concurrency and reports partial failures in input order", async () => {
    const entries = [1, 2, 3, 4, 5].map((id) => ({ id }));
    const items = createAssetDeleteBatchItems(entries, (entry) => `res-${entry.id}`);
    const statuses = new Map(items.map((item) => [item.id, item.status]));
    const statusHistory = new Map(items.map((item) => [item.id, []]));
    let active = 0;
    let maxActive = 0;

    const result = await runAssetDeleteBatch({
      items,
      deleteEntry: async ({ id }) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        if (id === 2 || id === 5) throw new Error(`failed:${id}`);
      },
      onItemChange: (id, patch) => {
        if (patch.status) {
          statuses.set(id, patch.status);
          statusHistory.get(id)?.push(patch.status);
        }
      },
    });

    expect(maxActive).toBe(3);
    expect(result.deleted).toBe(3);
    expect(result.failed.map(({ entry, error }) => ({
      id: entry.id,
      message: error instanceof Error ? error.message : String(error),
    }))).toEqual([
      { id: 2, message: "failed:2" },
      { id: 5, message: "failed:5" },
    ]);
    expect([...statuses.entries()]).toEqual([
      ["res-1", "succeeded"],
      ["res-2", "failed"],
      ["res-3", "succeeded"],
      ["res-4", "succeeded"],
      ["res-5", "failed"],
    ]);
    for (const history of statusHistory.values()) {
      expect(history[0]).toBe("deleting");
      expect(["succeeded", "failed"]).toContain(history[1]);
    }
  });
});
