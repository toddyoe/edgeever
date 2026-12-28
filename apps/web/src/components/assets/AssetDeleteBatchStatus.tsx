import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { AlertCircle, Check, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonTooltip } from "@/components/ui/button-tooltip";
import {
  countAssetDeleteBatchItems,
  type AssetDeleteBatchItem,
} from "@/lib/asset-delete-batch";

export const AssetDeleteBatchStatus = <T,>({
  items,
  running,
  onDismiss,
}: {
  items: readonly AssetDeleteBatchItem<T>[];
  running: boolean;
  onDismiss: () => void;
}) => {
  const { t } = useTranslation();
  const counts = useMemo(() => countAssetDeleteBatchItems(items), [items]);
  const completed = counts.succeeded + counts.failed;

  return (
    <section
      data-testid="asset-delete-batch-status"
      className="mx-auto mt-3 w-full max-w-6xl overflow-hidden rounded-lg border border-slate-200 bg-workspace-canvas"
      aria-label={t("assets.batchDeleteTitle", { count: items.length })}
    >
      <div className="flex items-center gap-2 px-3 py-2">
        {running ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-600" />
        ) : counts.failed > 0 ? (
          <AlertCircle className="h-4 w-4 shrink-0 text-rose-600" />
        ) : (
          <Check className="h-4 w-4 shrink-0 text-slate-600" />
        )}
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-slate-800" role="status" aria-live="polite">
            {running
              ? t("assets.batchDeleteProgress", { completed, total: items.length })
              : t("assets.batchDeleteFinished")}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {running
              ? t("assets.batchDeleteInProgressResult", {
                deleted: counts.succeeded,
                failed: counts.failed,
                deleting: counts.deleting,
              })
              : t("assets.batchDeleteResult", { deleted: counts.succeeded, failed: counts.failed })}
          </p>
        </div>
        {!running ? (
          <ButtonTooltip title={t("common.close")}>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("common.close")}
              onClick={onDismiss}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </ButtonTooltip>
        ) : null}
      </div>
    </section>
  );
};
