import {
  classifyAssetCategory,
  resourceNameKey,
  type AssetCategory,
} from "@edgeever/shared";
import type { AppContext, AuditActor } from "./api-context";
import { AppError } from "./app-error";
import { auditStatement } from "./audit";
import { createId, isoNow } from "./entity-utils";
import { synchronizeRenamedResourceLabels } from "./resource-reference-service";
import type { ResourceRow } from "./resource-service";
import type { BlobStoreAdapter } from "./storage-contract";

export type ResourceContentReplacementTarget = {
  filename: string;
  preserveFilename: boolean;
  mimeType: string;
  assetCategory: AssetCategory;
  nameKey: string;
  nextObjectKey: string;
  putOptions: {
    httpMetadata: { contentType: string; cacheControl: string };
    customMetadata: Record<string, string>;
  };
};

export const planResourceContentReplacement = (
  current: ResourceRow,
  input: { filename: string; preserveFilename?: boolean; mimeType: string },
): ResourceContentReplacementTarget => {
  const filename = input.filename || current.filename || current.id;
  const mimeType = input.mimeType || "application/octet-stream";
  const customMetadata: Record<string, string> = { resourceId: current.id, filename };
  if (current.memo_id) customMetadata.memoId = current.memo_id;
  // Keep the directory, not the previous version suffix: repeated saves must
  // not grow beyond filesystem/object-store key limits.
  const objectDirectory = current.object_key.slice(0, current.object_key.lastIndexOf("/") + 1);
  return {
    filename,
    preserveFilename: Boolean(input.preserveFilename),
    mimeType,
    assetCategory: classifyAssetCategory(mimeType, filename),
    nameKey: resourceNameKey(filename),
    nextObjectKey: `${objectDirectory}${current.id}.version-${createId("blob")}`,
    putOptions: {
      httpMetadata: { contentType: mimeType, cacheControl: "private, max-age=3600" },
      customMetadata,
    },
  };
};

export const commitResourceContentReplacement = async (input: {
  context: AppContext;
  current: ResourceRow;
  expectedContentHash: string;
  target: ResourceContentReplacementTarget;
  contentHash: string;
  byteSize: number;
  actor: AuditActor;
  store: Pick<BlobStoreAdapter, "delete">;
}): Promise<ResourceRow> => {
  const { context, current, expectedContentHash, target, contentHash, byteSize, actor, store } = input;
  let candidateMayBeLive = true;
  try {
    const now = isoNow();
    // A failed database response does not prove that its write failed. Retain
    // bytes once the pointer update is submitted unless it is confirmed unused.
    const updated = await context.env.storage.db.prepare(
      `UPDATE resources
       SET object_key = ?, mime_type = ?, asset_category = ?, filename = COALESCE(?, filename),
           name_key = ?, byte_size = ?, sha256 = ?, width = NULL, height = NULL,
           revision = revision + 1, updated_at = ?
       WHERE id = ? AND sha256 = ? AND is_deleted = 0
       RETURNING id, public_code, workspace_id, folder_id, memo_id, original_memo_id, bucket_name,
                 object_key, storage_config_id, kind, asset_category, mime_type, filename,
                 name_key, byte_size, sha256, width, height, revision, created_at, updated_at`,
    ).bind(
      target.nextObjectKey,
      target.mimeType,
      target.assetCategory,
      // NULL preserves the value held by this UPDATE, not the earlier read.
      target.preserveFilename ? null : target.filename,
      target.nameKey,
      byteSize,
      contentHash,
      now,
      current.id,
      expectedContentHash,
    ).first<ResourceRow>();
    if (!updated) {
      candidateMayBeLive = false;
      throw new AppError("resource_conflict", "The resource changed while it was being saved.", 409);
    }

    if (!target.preserveFilename && updated.filename && updated.filename !== current.filename) {
      await synchronizeRenamedResourceLabels(context.env.storage.db, current.id, updated.filename);
    }

    await auditStatement(
      context.env.storage.db,
      actor.actorType,
      actor.actorId,
      "resource.content.update",
      "resource",
      current.id,
      {
        memoId: current.memo_id,
        previousContentHash: current.sha256,
        contentHash,
        byteSize,
        mimeType: target.mimeType,
      },
    ).run();
    await store.delete(current.object_key).catch(() => undefined);
    return updated;
  } catch (error) {
    if (!candidateMayBeLive) await store.delete(target.nextObjectKey).catch(() => undefined);
    throw error;
  }
};
