import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const assetsPaneSource = readFileSync(new URL("./AssetsPane.tsx", import.meta.url), "utf8");
const assetsPanePartsSource = readFileSync(new URL("./AssetsPaneParts.tsx", import.meta.url), "utf8");
const deleteBatchHookSource = readFileSync(new URL("./assets/useAssetDeleteBatch.ts", import.meta.url), "utf8");
const deleteBatchStatusSource = readFileSync(new URL("./assets/AssetDeleteBatchStatus.tsx", import.meta.url), "utf8");

describe("attachment batch delete UI", () => {
  test("closes the confirmation and runs the batch in the page background", () => {
    expect(assetsPaneSource).not.toContain("bulkDeleteMutation");
    expect(assetsPaneSource).toContain("useAssetDeleteBatch({");
    expect(assetsPaneSource).toContain("setBulkDeleteOpen(false)");
    expect(assetsPaneSource).toContain("bulkDelete.start(selected)");
    expect(assetsPaneSource).toContain("onConfirm={startBulkDelete}");
    expect(assetsPaneSource).toContain("<AssetDeleteBatchStatus");
  });

  test("shows progress and the final result on the page", () => {
    expect(deleteBatchHookSource).toContain("runAssetDeleteBatch({");
    expect(deleteBatchHookSource).toContain("setSelectionMode(true)");
    expect(deleteBatchHookSource).toContain("setSelectedEntries(new Map(result.failed");
    expect(deleteBatchStatusSource).toContain('t("assets.batchDeleteProgress"');
    expect(deleteBatchStatusSource).toContain('t("assets.batchDeleteInProgressResult"');
    expect(deleteBatchStatusSource).toContain('t("assets.batchDeleteFinished"');
    expect(deleteBatchStatusSource).toContain('t("assets.batchDeleteResult"');
    expect(deleteBatchStatusSource).toContain('role="status"');
  });

  test("keeps the existing referenced-note failure dialog and list rendering", () => {
    expect(deleteBatchHookSource).toContain("parseResourceInUseError(error)");
    expect(deleteBatchHookSource).toContain("setBlockedDelete({");
    expect(deleteBatchHookSource).toContain("message: result.deleted > 0");
    expect(assetsPaneSource).toContain("<ResourceDeleteBlockedDialog");
    expect(assetsPanePartsSource).toContain("blocks.map(({ entry, details })");
    expect(assetsPanePartsSource).toContain('t("assets.deleteBlockedNoteCount"');
  });
});
