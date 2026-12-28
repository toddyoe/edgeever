import type { ResourceRow } from "./resource-service";
import type { DatabaseAdapter } from "./storage-contract";

/**
 * Resolves a single-resource public share address within the signed-in
 * workspace. Public access state and passwords are intentionally not checked:
 * callers still enforce authenticated resource and folder permissions.
 */
export const getResourceRowByAssetShareCode = async (
  database: DatabaseAdapter,
  workspaceId: string,
  shareCode: string,
): Promise<ResourceRow | null> => database.prepare(
  `SELECT r.id, r.public_code, r.workspace_id, r.folder_id, r.memo_id, r.original_memo_id,
          r.bucket_name, r.object_key, r.storage_config_id, r.kind, r.asset_category, r.mime_type,
          r.filename, r.name_key, r.byte_size, r.sha256, r.width, r.height, r.revision,
          r.created_at, r.updated_at, r.is_deleted, r.metadata_json
   FROM asset_shares sh
   INNER JOIN resources r
     ON r.id = sh.resource_id
    AND r.workspace_id = sh.workspace_id
   WHERE sh.workspace_id = ?
     AND sh.public_code = ?
     AND sh.resource_id IS NOT NULL
     AND sh.folder_id IS NULL
     AND r.is_deleted = 0
   LIMIT 1`,
).bind(workspaceId, shareCode).first<ResourceRow>();
