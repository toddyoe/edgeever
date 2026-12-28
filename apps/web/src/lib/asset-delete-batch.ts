import pLimit from "p-limit";

export type AssetDeleteBatchItemStatus = "queued" | "deleting" | "succeeded" | "failed";

export type AssetDeleteBatchItem<T> = {
  id: string;
  entry: T;
  status: AssetDeleteBatchItemStatus;
  error?: unknown;
};

export type AssetDeleteBatchItemPatch = Partial<
  Pick<AssetDeleteBatchItem<unknown>, "status" | "error">
>;

export type AssetDeleteBatchResult<T> = {
  deleted: number;
  failed: Array<{ entry: T; error: unknown }>;
};

const ASSET_DELETE_CONCURRENCY = 3;

export const createAssetDeleteBatchItems = <T>(
  entries: readonly T[],
  getKey: (entry: T) => string,
): AssetDeleteBatchItem<T>[] => {
  const seen = new Set<string>();
  const items: AssetDeleteBatchItem<T>[] = [];
  for (const entry of entries) {
    const id = getKey(entry);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    items.push({ id, entry, status: "queued" });
  }
  return items;
};

export const countAssetDeleteBatchItems = <T>(
  items: readonly AssetDeleteBatchItem<T>[],
) => {
  const counts: Record<AssetDeleteBatchItemStatus, number> = {
    queued: 0,
    deleting: 0,
    succeeded: 0,
    failed: 0,
  };
  for (const item of items) counts[item.status] += 1;
  return counts;
};

export const runAssetDeleteBatch = async <T>({
  items,
  deleteEntry,
  onItemChange,
  concurrency = ASSET_DELETE_CONCURRENCY,
}: {
  items: readonly AssetDeleteBatchItem<T>[];
  deleteEntry: (entry: T) => Promise<unknown>;
  onItemChange: (id: string, patch: AssetDeleteBatchItemPatch) => void;
  concurrency?: number;
}): Promise<AssetDeleteBatchResult<T>> => {
  const limit = pLimit(Math.max(1, Math.floor(concurrency)));
  const queued = items.filter((item) => item.status === "queued");
  const outcomes = await Promise.all(
    queued.map((item) => limit(async (): Promise<
      | { entry: T; status: "succeeded" }
      | { entry: T; status: "failed"; error: unknown }
    > => {
      onItemChange(item.id, { status: "deleting", error: undefined });
      try {
        await deleteEntry(item.entry);
        onItemChange(item.id, { status: "succeeded", error: undefined });
        return { entry: item.entry, status: "succeeded" };
      } catch (error) {
        onItemChange(item.id, { status: "failed", error });
        return { entry: item.entry, status: "failed", error };
      }
    })),
  );

  const failed: AssetDeleteBatchResult<T>["failed"] = [];
  for (const outcome of outcomes) {
    if (outcome.status === "failed") failed.push({ entry: outcome.entry, error: outcome.error });
  }
  return { deleted: outcomes.length - failed.length, failed };
};
