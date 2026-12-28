import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { TFunction } from "i18next";
import {
  createAssetDeleteBatchItems,
  runAssetDeleteBatch,
  type AssetDeleteBatchItem,
} from "@/lib/asset-delete-batch";
import { isResourceInUseError, parseResourceInUseError } from "@/lib/asset-delete-references";
import type { EdgeEverRepository } from "@/lib/repository";
import {
  entryKey,
  type AssetEntry,
  type BlockedResourceDeleteState,
  type ResourceDeleteBlock,
} from "../assets-pane-model";

type AssetsFeedback = {
  tone: "info" | "error";
  message: string;
};

export const useAssetDeleteBatch = ({
  repository,
  refresh,
  setSelectionMode,
  setSelectedEntries,
  setBlockedDelete,
  setFeedback,
  t,
}: {
  repository: EdgeEverRepository;
  refresh: () => Promise<void>;
  setSelectionMode: Dispatch<SetStateAction<boolean>>;
  setSelectedEntries: Dispatch<SetStateAction<Map<string, AssetEntry>>>;
  setBlockedDelete: Dispatch<SetStateAction<BlockedResourceDeleteState | null>>;
  setFeedback: Dispatch<SetStateAction<AssetsFeedback | null>>;
  t: TFunction;
}) => {
  const [items, setItems] = useState<AssetDeleteBatchItem<AssetEntry>[]>([]);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);

  const updateItem = (
    id: string,
    patch: Partial<Pick<AssetDeleteBatchItem<AssetEntry>, "status" | "error">>,
  ) => {
    setItems((current) => current.map((item) => (
      item.id === id ? { ...item, ...patch } : item
    )));
  };

  const start = (entries: readonly AssetEntry[]) => {
    if (runningRef.current || entries.length === 0) return;
    const nextItems = createAssetDeleteBatchItems(entries, entryKey);
    if (nextItems.length === 0) return;

    runningRef.current = true;
    setSelectionMode(true);
    setBlockedDelete(null);
    setFeedback(null);
    setItems(nextItems);
    setRunning(true);

    void (async () => {
      try {
        const result = await runAssetDeleteBatch({
          items: nextItems,
          deleteEntry: (entry) => entry.type === "folder"
            ? repository.deleteResourceFolder(entry.folder.id)
            : repository.deleteAssetFile(entry.resource.id),
          onItemChange: updateItem,
        });
        if (result.failed.length === 0) {
          setSelectionMode(false);
          setSelectedEntries(new Map());
        } else {
          setSelectedEntries(new Map(result.failed.map(({ entry }) => [entryKey(entry), entry])));
          setSelectionMode(true);
          const blocked = result.failed.flatMap(({ entry, error }): ResourceDeleteBlock[] => {
            if (entry.type !== "resource") return [];
            const details = parseResourceInUseError(error);
            return details ? [{ entry, details }] : [];
          });
          if (blocked.length > 0) {
            setBlockedDelete({
              blocks: blocked,
              otherFailureCount: result.failed.length - blocked.length,
            });
          }
          setFeedback({
            tone: "error",
            message: result.deleted > 0
              ? t("assets.batchDeletePartial", { deleted: result.deleted, failed: result.failed.length })
              : result.failed.some(({ error }) => isResourceInUseError(error))
                ? t("assets.deleteBlockedDescription")
                : t("assets.batchDeleteFailed", { failed: result.failed.length }),
          });
        }
        try {
          await refresh();
        } catch {
          // Keep the final delete outcome visible even if the list refresh fails.
        }
      } catch (error) {
        setItems((current) => current.map((item) => (
          item.status === "succeeded" || item.status === "failed"
            ? item
            : { ...item, status: "failed", error }
        )));
        setFeedback({
          tone: "error",
          message: t("assets.batchDeleteFailed", { failed: nextItems.length }),
        });
      } finally {
        runningRef.current = false;
        setRunning(false);
      }
    })();
  };

  const dismiss = () => {
    if (!runningRef.current) setItems([]);
  };

  return { items, running, runningRef, start, dismiss };
};
