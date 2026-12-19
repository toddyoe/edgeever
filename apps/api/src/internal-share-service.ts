import {
  createExcerpt,
  docToText,
  emptyDoc,
  getDiagramSummary,
  getInfographicSummary,
  getPosterSummary,
  getTableSummary,
  getWhiteboardSummary,
  markdownToDoc,
  type InternalAssetShare,
  type InternalShareGrantInput,
  type InternalShareRevokeInput,
  type InternalShareBatchResponse,
  type InternalShareBatchTarget,
  type InternalMemoShare,
  type InternalNotebookShare,
  type InternalSharePermission,
  type InternalShareCreateInput,
  type InternalShareRecipient,
  type AssetSearchHitsResponse,
  type ResourceFolderItemsResponse,
  type SharedWithMeAsset,
  type SharedWithMeMemoDetail,
  type SharedWithMeMemoSummary,
  type SharedWithMeNotebook,
  type SharedWithMeSummary,
  type TiptapDoc,
} from "@edgeever/shared";
import type { AuditActor } from "./api-context";
import {
  getResourceFolderBreadcrumb,
  getResourceFolderBreadcrumbs,
  listAssetFolderSearchHits,
  mapResourceFolder,
} from "./asset-library-service";
import { AppError } from "./app-error";
import { audit, auditStatement } from "./audit";
import { clampNumber, createId, isoNow, parseJsonArray } from "./entity-utils";
import { escapeLike, type MemoSummaryRow } from "./memo-list-service";
import { buildMemoSearchQuery } from "./memo-search-index";
import { mapResource, mapResourceListItem, type ResourceListRow, type ResourceRow } from "./resource-service";
import type { DatabaseAdapter } from "./storage-contract";
import { hydrateSharedMemo } from "./table-memo-storage";
import { notebookIdsBind } from "./token-notebook-access";

const DEFAULT_SHARED_MEMO_LIMIT = 50;
const MAX_SHARED_MEMO_LIMIT = 100;
const MAX_NOTEBOOK_DEPTH = 64;

type RecipientRow = {
  id: string;
  username: string;
  display_name: string | null;
};

type InternalShareRow = {
  id: string;
  target_id: string;
  target_user_id: string;
  target_username: string;
  target_display_name: string | null;
  permission: InternalSharePermission;
  expires_at: string | null;
  view_count: number;
  last_viewed_at: string | null;
  track_views: number;
  show_location: number;
  created_at: string;
  updated_at: string;
};

type SharedNotebookTreeRow = {
  id: string;
  parent_id: string | null;
  name: string;
  sort_order: number;
  root_shared_notebook_id: string;
  shared_at: string;
  share_id: string;
  permission: InternalSharePermission;
  expires_at: string | null;
  owner_user_id: string;
  owner_username: string;
  owner_display_name: string | null;
  depth: number;
  track_views: number;
  show_location: number;
};

type SharedMemoSummaryRow = MemoSummaryRow & {
  owner_user_id: string;
  owner_username: string;
  owner_display_name: string | null;
  notebook_name: string | null;
  direct_shared_at: string | null;
  direct_share_id: string | null;
  direct_permission: InternalSharePermission | null;
  direct_expires_at: string | null;
  direct_track_views: number | null;
  direct_show_location: number | null;
  share_sort_at: string;
};

type SharedMemoDetailRow = SharedMemoSummaryRow & {
  workspace_id: string;
  content_json: string;
  content_markdown: string;
  content_text: string;
  content_hash: string;
  shared_table_revision?: number | null;
  stored_shared_table_revision?: number | null;
  source_memo_ids: string;
  merge_source_count: number;
  merged_into_memo_id: string | null;
};

type SharedMemoCursor = {
  updatedAt: string;
  id: string;
};

const parseDoc = (raw: string): TiptapDoc => {
  try {
    return JSON.parse(raw) as TiptapDoc;
  } catch {
    return emptyDoc();
  }
};

export const isInternalShareExpired = (expiresAt: string | null | undefined, now = Date.now()) =>
  Boolean(expiresAt && Date.parse(expiresAt) <= now);

export const normalizeInternalShareExpiry = (expiresAt: string | null | undefined) => {
  if (!expiresAt) return null;
  const normalized = new Date(expiresAt).toISOString();
  if (Date.parse(normalized) <= Date.now()) {
    throw new AppError("share_expiry_invalid", "The expiry must be in the future", 400);
  }
  return normalized;
};

const internalShareCapabilities = (
  permission: InternalSharePermission,
  expiresAt: string | null,
) => {
  const expired = isInternalShareExpired(expiresAt);
  return {
    permission,
    expiresAt,
    expired,
    canPreview: !expired,
    canDownload: !expired && permission === "download",
    canTransfer: !expired && permission === "download",
  };
};

const encodeCursor = (updatedAt: string, id: string) => {
  const bytes = new TextEncoder().encode(JSON.stringify({ updatedAt, id }));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};

const decodeCursor = (value: string | undefined): SharedMemoCursor | null => {
  if (!value) return null;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const bytes = Uint8Array.from(atob(padded), (ch) => ch.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<SharedMemoCursor>;
    if (typeof parsed.updatedAt === "string" && typeof parsed.id === "string") {
      return { updatedAt: parsed.updatedAt, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
};

const mapSharedMemoSummary = (
  row: SharedMemoSummaryRow,
  notebookShareMap: Map<string, SharedWithMeNotebook>,
): SharedWithMeMemoSummary => {
  const nbShare = notebookShareMap.get(row.notebook_id);
  const directActive = Boolean(row.direct_share_id && !isInternalShareExpired(row.direct_expires_at));
  const notebookActive = Boolean(nbShare && !nbShare.expired);
  const shareSource: "memo" | "notebook" = row.direct_share_id ? "memo" : "notebook";
  const sharedAt = row.direct_shared_at ?? nbShare?.sharedAt ?? row.updated_at;
  const permission = (directActive || notebookActive)
    && (row.direct_permission === "download" || nbShare?.permission === "download")
    ? "download"
    : row.direct_permission ?? nbShare?.permission ?? "read";
  const expiresAt = directActive
    ? row.direct_expires_at
    : notebookActive
      ? nbShare?.expiresAt ?? null
      : row.direct_expires_at ?? nbShare?.expiresAt ?? null;
  const showLocation = directActive
    ? row.direct_show_location !== 0
    : nbShare?.showLocation !== false;
  const trackViews = directActive
    ? row.direct_track_views === 1
    : nbShare?.trackViews === true;
  const tableSummary = getTableSummary(row.content_markdown);
  if (tableSummary.tablePreview && row.shared_table_count != null) {
    tableSummary.tablePreview.recordCount = row.shared_table_count;
  }
  return {
    id: row.id,
    notebookId: row.notebook_id,
    title: row.title,
    excerpt:
      row.excerpt ||
      createExcerpt(row.content_text ?? "") ||
      createExcerpt(docToText(markdownToDoc(row.content_markdown ?? ""))),
    ...getDiagramSummary(row.content_markdown),
    ...getInfographicSummary(row.content_markdown),
    ...getPosterSummary(row.content_markdown),
    ...(row.is_poster !== undefined ? { poster: Boolean(row.is_poster) } : {}),
    ...getWhiteboardSummary(row.content_markdown),
    ...(row.is_whiteboard !== undefined ? { whiteboard: Boolean(row.is_whiteboard) } : {}),
    ...tableSummary,
    tags: parseJsonArray(row.tags_json),
    isPinned: Boolean(row.is_pinned),
    isArchived: Boolean(row.is_archived),
    isDeleted: Boolean(row.is_deleted),
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    owner: {
      id: row.owner_user_id,
      username: row.owner_username,
      displayName: row.owner_display_name,
    },
    notebookName: showLocation ? row.notebook_name : null,
    shareSource,
    shareId: row.direct_share_id ?? nbShare?.shareId ?? "",
    sharedAt,
    trackViews,
    showLocation,
    ...internalShareCapabilities(permission, expiresAt),
  };
};

const resolveRecipientUser = async (
  db: DatabaseAdapter,
  currentUserId: string,
  workspaceId: string,
  input: { userId?: string; username?: string },
) => {
  const row = input.userId
    ? await db.prepare(
      `SELECT u.id, u.username, u.display_name, wm.workspace_id
       FROM users u
       INNER JOIN workspace_members wm ON wm.user_id = u.id
       WHERE u.id = ? AND u.is_disabled = 0`,
    ).bind(input.userId).first<RecipientRow & { workspace_id: string }>()
    : await db.prepare(
      `SELECT u.id, u.username, u.display_name, wm.workspace_id
       FROM users u
       INNER JOIN workspace_members wm ON wm.user_id = u.id
       WHERE u.username = ? AND u.is_disabled = 0`,
    ).bind(input.username?.trim() ?? "").first<RecipientRow & { workspace_id: string }>();

  if (!row) {
    throw new AppError("not_found", "Target user not found or disabled", 404);
  }
  if (row.id === currentUserId || row.workspace_id === workspaceId) {
    throw new AppError("cannot_share_with_self", "Cannot share with your own account", 400);
  }
  return row;
};

export const resolveRecipientUsers = async (
  db: DatabaseAdapter,
  currentUserId: string,
  workspaceId: string,
  userIds: string[],
) => {
  const uniqueIds = [...new Set(userIds)];
  if (uniqueIds.length === 0) return [];
  const rows = await db.prepare(
    `SELECT u.id, u.username, u.display_name,
            MAX(CASE WHEN wm.workspace_id = ? THEN 1 ELSE 0 END) AS in_current_workspace
     FROM users u
     INNER JOIN workspace_members wm ON wm.user_id = u.id
     WHERE u.id IN (SELECT value FROM json_each(?)) AND u.is_disabled = 0
     GROUP BY u.id, u.username, u.display_name`,
  ).bind(workspaceId, JSON.stringify(uniqueIds)).all<RecipientRow & { in_current_workspace: number }>();
  if (rows.results.length !== uniqueIds.length) {
    throw new AppError("not_found", "Target user not found or disabled", 404);
  }
  if (rows.results.some((row) => row.id === currentUserId || row.in_current_workspace === 1)) {
    throw new AppError("cannot_share_with_self", "Cannot share with your own account", 400);
  }
  return rows.results.map(({ id, username, display_name }) => ({ id, username, display_name }));
};

const mapInternalShareFields = (row: InternalShareRow) => ({
  permission: row.permission,
  expiresAt: row.expires_at,
  viewCount: row.view_count ?? 0,
  lastViewedAt: row.last_viewed_at,
  trackViews: row.track_views === 1,
  showLocation: row.show_location !== 0,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export const listInternalShareRecipients = async (
  db: DatabaseAdapter,
  currentUserId: string,
  query?: string,
): Promise<InternalShareRecipient[]> => {
  const trimmed = query?.trim() ?? "";
  const hasQuery = trimmed.length > 0;
  const like = `%${escapeLike(trimmed)}%`;
  const sql = `SELECT u.id, u.username, u.display_name
    FROM users u
    INNER JOIN workspace_members wm ON wm.user_id = u.id
    WHERE u.is_disabled = 0 AND u.id <> ?
      ${hasQuery ? "AND (u.username LIKE ? ESCAPE '\\' OR COALESCE(u.display_name, '') LIKE ? ESCAPE '\\')" : ""}
    ORDER BY u.username ASC
    LIMIT 50`;
  const rows = await (hasQuery
    ? db.prepare(sql).bind(currentUserId, like, like)
    : db.prepare(sql).bind(currentUserId)).all<RecipientRow>();
  return rows.results.map((row) => ({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
  }));
};

export const listMemoInternalShares = async (
  db: DatabaseAdapter,
  workspaceId: string,
  memoId: string,
): Promise<InternalMemoShare[] | null> => {
  const memo = await db.prepare(
    `SELECT m.id
     FROM memos m
     INNER JOIN notebooks n ON n.id = m.notebook_id AND n.workspace_id = m.workspace_id
     WHERE m.id = ? AND m.workspace_id = ? AND m.is_deleted = 0 AND n.is_deleted = 0`,
  ).bind(memoId, workspaceId).first<{ id: string }>();
  if (!memo) return null;

  const rows = await db.prepare(
    `SELECT s.id, s.memo_id AS target_id, s.target_user_id, u.username AS target_username,
            u.display_name AS target_display_name, s.permission, s.expires_at,
            s.view_count, s.last_viewed_at, s.track_views, s.show_location, s.created_at, s.updated_at
     FROM internal_memo_shares s
     INNER JOIN users u ON u.id = s.target_user_id
     WHERE s.memo_id = ? AND s.workspace_id = ? AND u.is_disabled = 0
     ORDER BY s.updated_at DESC, u.username ASC`,
  ).bind(memoId, workspaceId).all<InternalShareRow>();

  return rows.results.map((row) => ({
    id: row.id,
    memoId: row.target_id,
    targetUserId: row.target_user_id,
    targetUsername: row.target_username,
    targetDisplayName: row.target_display_name,
    ...mapInternalShareFields(row),
  }));
};

export const grantMemoInternalShare = async (
  db: DatabaseAdapter,
  workspaceId: string,
  currentUserId: string,
  memoId: string,
  input: InternalShareCreateInput,
  actor: AuditActor,
): Promise<InternalMemoShare> => {
  const memo = await db.prepare(
    `SELECT m.id
     FROM memos m
     INNER JOIN notebooks n ON n.id = m.notebook_id AND n.workspace_id = m.workspace_id
     WHERE m.id = ? AND m.workspace_id = ? AND m.is_deleted = 0 AND n.is_deleted = 0`,
  ).bind(memoId, workspaceId).first<{ id: string }>();
  if (!memo) throw new AppError("not_found", "Memo not found", 404);

  const recipient = await resolveRecipientUser(db, currentUserId, workspaceId, input);
  const now = isoNow();
  const id = createId("ish");
  const permission = input.permission ?? "read";
  const expiresAt = normalizeInternalShareExpiry(input.expiresAt);
  const trackViews = input.trackViews ?? false;
  const showLocation = input.showLocation ?? true;

  await db.prepare(
    `INSERT INTO internal_memo_shares (
       id, memo_id, workspace_id, target_user_id, permission, expires_at, track_views, show_location,
       created_by, created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(memo_id, target_user_id) DO UPDATE SET
       permission = excluded.permission,
       expires_at = excluded.expires_at,
       track_views = excluded.track_views,
       show_location = excluded.show_location,
       updated_at = excluded.updated_at`,
  ).bind(id, memoId, workspaceId, recipient.id, permission, expiresAt, Number(trackViews), Number(showLocation), actor.actorId, now, now).run();

  await audit(db, actor.actorType, actor.actorId, "internal_memo_share.grant", "memo", memoId, {
    targetUserId: recipient.id,
    permission,
    expiresAt,
    trackViews,
    showLocation,
  });

  const saved = await db.prepare(
    `SELECT s.id, s.memo_id AS target_id, s.target_user_id, u.username AS target_username,
            u.display_name AS target_display_name, s.permission, s.expires_at,
            s.view_count, s.last_viewed_at, s.track_views, s.show_location, s.created_at, s.updated_at
     FROM internal_memo_shares s
     INNER JOIN users u ON u.id = s.target_user_id
     WHERE s.memo_id = ? AND s.workspace_id = ? AND s.target_user_id = ?`,
  ).bind(memoId, workspaceId, recipient.id).first<InternalShareRow>();
  if (!saved) throw new AppError("internal_error", "Failed to read saved share", 500);

  return {
    id: saved.id,
    memoId: saved.target_id,
    targetUserId: saved.target_user_id,
    targetUsername: saved.target_username,
    targetDisplayName: saved.target_display_name,
    ...mapInternalShareFields(saved),
  };
};

export const revokeMemoInternalShare = async (
  db: DatabaseAdapter,
  workspaceId: string,
  memoId: string,
  targetUserId: string,
  actor: AuditActor,
): Promise<boolean> => {
  const memo = await db.prepare(`SELECT id FROM memos WHERE id = ? AND workspace_id = ?`)
    .bind(memoId, workspaceId).first<{ id: string }>();
  if (!memo) throw new AppError("not_found", "Memo not found", 404);

  const deleted = await db.prepare(
    `DELETE FROM internal_memo_shares WHERE memo_id = ? AND workspace_id = ? AND target_user_id = ?`,
  ).bind(memoId, workspaceId, targetUserId).run();
  if ((deleted.meta?.changes ?? 0) === 0) return false;

  await audit(db, actor.actorType, actor.actorId, "internal_memo_share.revoke", "memo", memoId, {
    targetUserId,
  });
  return true;
};

export const listNotebookInternalShares = async (
  db: DatabaseAdapter,
  workspaceId: string,
  notebookId: string,
): Promise<InternalNotebookShare[] | null> => {
  const notebook = await db.prepare(
    `SELECT id FROM notebooks WHERE id = ? AND workspace_id = ? AND is_deleted = 0`,
  ).bind(notebookId, workspaceId).first<{ id: string }>();
  if (!notebook) return null;

  const rows = await db.prepare(
    `SELECT s.id, s.notebook_id AS target_id, s.target_user_id, u.username AS target_username,
            u.display_name AS target_display_name, s.permission, s.expires_at,
            s.view_count, s.last_viewed_at, s.track_views, s.show_location, s.created_at, s.updated_at
     FROM internal_notebook_shares s
     INNER JOIN users u ON u.id = s.target_user_id
     WHERE s.notebook_id = ? AND s.workspace_id = ? AND u.is_disabled = 0
     ORDER BY s.updated_at DESC, u.username ASC`,
  ).bind(notebookId, workspaceId).all<InternalShareRow>();

  return rows.results.map((row) => ({
    id: row.id,
    notebookId: row.target_id,
    targetUserId: row.target_user_id,
    targetUsername: row.target_username,
    targetDisplayName: row.target_display_name,
    ...mapInternalShareFields(row),
  }));
};

export const grantNotebookInternalShare = async (
  db: DatabaseAdapter,
  workspaceId: string,
  currentUserId: string,
  notebookId: string,
  input: InternalShareCreateInput,
  actor: AuditActor,
): Promise<InternalNotebookShare> => {
  const notebook = await db.prepare(
    `SELECT id FROM notebooks WHERE id = ? AND workspace_id = ? AND is_deleted = 0`,
  ).bind(notebookId, workspaceId).first<{ id: string }>();
  if (!notebook) throw new AppError("not_found", "Notebook not found", 404);

  const recipient = await resolveRecipientUser(db, currentUserId, workspaceId, input);
  const now = isoNow();
  const id = createId("inb");
  const permission = input.permission ?? "read";
  const expiresAt = normalizeInternalShareExpiry(input.expiresAt);
  const trackViews = input.trackViews ?? false;
  const showLocation = input.showLocation ?? true;

  await db.prepare(
    `INSERT INTO internal_notebook_shares (
       id, notebook_id, workspace_id, target_user_id, permission, expires_at, track_views, show_location,
       created_by, created_at, updated_at
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(notebook_id, target_user_id) DO UPDATE SET
       permission = excluded.permission,
       expires_at = excluded.expires_at,
       track_views = excluded.track_views,
       show_location = excluded.show_location,
       updated_at = excluded.updated_at`,
  ).bind(id, notebookId, workspaceId, recipient.id, permission, expiresAt, Number(trackViews), Number(showLocation), actor.actorId, now, now).run();

  await audit(db, actor.actorType, actor.actorId, "internal_notebook_share.grant", "notebook", notebookId, {
    targetUserId: recipient.id,
    permission,
    expiresAt,
    trackViews,
    showLocation,
  });

  const saved = await db.prepare(
    `SELECT s.id, s.notebook_id AS target_id, s.target_user_id, u.username AS target_username,
            u.display_name AS target_display_name, s.permission, s.expires_at,
            s.view_count, s.last_viewed_at, s.track_views, s.show_location, s.created_at, s.updated_at
     FROM internal_notebook_shares s
     INNER JOIN users u ON u.id = s.target_user_id
     WHERE s.notebook_id = ? AND s.workspace_id = ? AND s.target_user_id = ?`,
  ).bind(notebookId, workspaceId, recipient.id).first<InternalShareRow>();
  if (!saved) throw new AppError("internal_error", "Failed to read saved share", 500);

  return {
    id: saved.id,
    notebookId: saved.target_id,
    targetUserId: saved.target_user_id,
    targetUsername: saved.target_username,
    targetDisplayName: saved.target_display_name,
    ...mapInternalShareFields(saved),
  };
};

export const revokeNotebookInternalShare = async (
  db: DatabaseAdapter,
  workspaceId: string,
  notebookId: string,
  targetUserId: string,
  actor: AuditActor,
): Promise<boolean> => {
  const notebook = await db.prepare(`SELECT id FROM notebooks WHERE id = ? AND workspace_id = ?`)
    .bind(notebookId, workspaceId).first<{ id: string }>();
  if (!notebook) throw new AppError("not_found", "Notebook not found", 404);

  const deleted = await db.prepare(
    `DELETE FROM internal_notebook_shares WHERE notebook_id = ? AND workspace_id = ? AND target_user_id = ?`,
  ).bind(notebookId, workspaceId, targetUserId).run();
  if ((deleted.meta?.changes ?? 0) === 0) return false;

  await audit(db, actor.actorType, actor.actorId, "internal_notebook_share.revoke", "notebook", notebookId, {
    targetUserId,
  });
  return true;
};

export const getSharedWithMeSummary = async (
  db: DatabaseAdapter,
  targetUserId: string,
  viewerWorkspaceId: string,
): Promise<SharedWithMeSummary> => {
  const row = await db.prepare(
    `SELECT (
       EXISTS (
         SELECT 1
         FROM internal_memo_shares ims
         INNER JOIN users tu ON tu.id = ims.target_user_id AND tu.is_disabled = 0
         INNER JOIN memos m ON m.id = ims.memo_id AND m.workspace_id = ims.workspace_id AND m.is_deleted = 0
         INNER JOIN notebooks n ON n.id = m.notebook_id AND n.workspace_id = m.workspace_id AND n.is_deleted = 0
         INNER JOIN workspace_members wm ON wm.workspace_id = ims.workspace_id
         INNER JOIN users u ON u.id = wm.user_id AND u.is_disabled = 0
         WHERE ims.target_user_id = ? AND ims.workspace_id <> ?
       )
       OR EXISTS (
         SELECT 1
         FROM internal_notebook_shares ins
         INNER JOIN users tu ON tu.id = ins.target_user_id AND tu.is_disabled = 0
         INNER JOIN notebooks n ON n.id = ins.notebook_id AND n.workspace_id = ins.workspace_id AND n.is_deleted = 0
         INNER JOIN workspace_members wm ON wm.workspace_id = ins.workspace_id
         INNER JOIN users u ON u.id = wm.user_id AND u.is_disabled = 0
         WHERE ins.target_user_id = ? AND ins.workspace_id <> ?
       )
       OR EXISTS (
         SELECT 1
         FROM internal_asset_shares ias
         INNER JOIN users tu ON tu.id = ias.target_user_id AND tu.is_disabled = 0
         INNER JOIN workspace_members wm ON wm.workspace_id = ias.workspace_id
         INNER JOIN users u ON u.id = wm.user_id AND u.is_disabled = 0
         WHERE ias.target_user_id = ? AND ias.workspace_id <> ?
           AND (
             EXISTS (
               SELECT 1 FROM resources r
               WHERE r.id = ias.resource_id AND r.workspace_id = ias.workspace_id AND r.is_deleted = 0
             )
             OR EXISTS (
               SELECT 1 FROM resource_folders f
               WHERE f.id = ias.folder_id AND f.workspace_id = ias.workspace_id AND f.deleted_at IS NULL
             )
           )
       )
     ) AS has_shared`,
  ).bind(
    targetUserId,
    viewerWorkspaceId,
    targetUserId,
    viewerWorkspaceId,
    targetUserId,
    viewerWorkspaceId,
  ).first<{ has_shared: number }>();

  return {
    hasShared: Boolean(row?.has_shared),
  };
};

export type InternalAssetTargetKind = "resource" | "folder";

const internalAssetTarget = (kind: InternalAssetTargetKind) => kind === "resource"
  ? { column: "resource_id", entityType: "resource", auditPrefix: "internal_resource_share" }
  : { column: "folder_id", entityType: "resource_folder", auditPrefix: "internal_folder_share" };

type InternalAssetShareRow = InternalShareRow & {
  resource_id: string | null;
  folder_id: string | null;
};

const requireAssetTarget = async (
  db: DatabaseAdapter,
  workspaceId: string,
  kind: InternalAssetTargetKind,
  targetId: string,
) => {
  const target = kind === "resource"
    ? await db.prepare(
      `SELECT id FROM resources WHERE id = ? AND workspace_id = ? AND is_deleted = 0`,
    ).bind(targetId, workspaceId).first<{ id: string }>()
    : await db.prepare(
      `SELECT id FROM resource_folders WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
    ).bind(targetId, workspaceId).first<{ id: string }>();
  if (!target) {
    throw new AppError(
      "not_found",
      kind === "resource" ? "Resource not found" : "Attachment folder not found",
      404,
    );
  }
  return target;
};

const mapInternalAssetShare = (row: InternalAssetShareRow): InternalAssetShare => ({
  id: row.id,
  resourceId: row.resource_id,
  folderId: row.folder_id,
  targetUserId: row.target_user_id,
  targetUsername: row.target_username,
  targetDisplayName: row.target_display_name,
  ...mapInternalShareFields(row),
});

const internalAssetShareSelect = `
  SELECT s.id, COALESCE(s.resource_id, s.folder_id) AS target_id,
         s.resource_id, s.folder_id, s.target_user_id,
         u.username AS target_username, u.display_name AS target_display_name,
         s.permission, s.expires_at, s.view_count, s.last_viewed_at, s.track_views, s.show_location, s.created_at, s.updated_at
  FROM internal_asset_shares s
  INNER JOIN users u ON u.id = s.target_user_id`;

export const listAssetInternalShares = async (
  db: DatabaseAdapter,
  workspaceId: string,
  kind: InternalAssetTargetKind,
  targetId: string,
): Promise<InternalAssetShare[] | null> => {
  await requireAssetTarget(db, workspaceId, kind, targetId);
  const { column } = internalAssetTarget(kind);
  const rows = await db.prepare(
    `${internalAssetShareSelect}
     WHERE s.${column} = ? AND s.workspace_id = ? AND u.is_disabled = 0
     ORDER BY s.updated_at DESC, u.username ASC`,
  ).bind(targetId, workspaceId).all<InternalAssetShareRow>();
  return rows.results.map(mapInternalAssetShare);
};

export const grantAssetInternalShare = async (
  db: DatabaseAdapter,
  workspaceId: string,
  currentUserId: string,
  kind: InternalAssetTargetKind,
  targetId: string,
  input: InternalShareCreateInput,
  actor: AuditActor,
): Promise<InternalAssetShare> => {
  await requireAssetTarget(db, workspaceId, kind, targetId);
  const target = internalAssetTarget(kind);
  const recipient = await resolveRecipientUser(db, currentUserId, workspaceId, input);
  const now = isoNow();
  const id = createId("ias");
  const resourceId = kind === "resource" ? targetId : null;
  const folderId = kind === "folder" ? targetId : null;
  const permission = input.permission ?? "read";
  const expiresAt = normalizeInternalShareExpiry(input.expiresAt);
  const trackViews = input.trackViews ?? false;
  const showLocation = input.showLocation ?? true;

  await db.prepare(
    `INSERT INTO internal_asset_shares (
       id, workspace_id, resource_id, folder_id, target_user_id, permission,
       expires_at, track_views, show_location, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET
       permission = excluded.permission,
       expires_at = excluded.expires_at,
       track_views = excluded.track_views,
       show_location = excluded.show_location,
       updated_at = excluded.updated_at`,
  ).bind(
    id,
    workspaceId,
    resourceId,
    folderId,
    recipient.id,
    permission,
    expiresAt,
    Number(trackViews),
    Number(showLocation),
    actor.actorId,
    now,
    now,
  ).run();

  await audit(
    db,
    actor.actorType,
    actor.actorId,
    `${target.auditPrefix}.grant`,
    target.entityType,
    targetId,
    { targetUserId: recipient.id, permission, expiresAt, trackViews, showLocation },
  );

  const saved = await db.prepare(
    `${internalAssetShareSelect}
     WHERE s.${target.column} = ? AND s.workspace_id = ? AND s.target_user_id = ?`,
  ).bind(targetId, workspaceId, recipient.id).first<InternalAssetShareRow>();
  if (!saved) throw new AppError("internal_error", "Failed to read saved share", 500);
  return mapInternalAssetShare(saved);
};

export const revokeAssetInternalShare = async (
  db: DatabaseAdapter,
  workspaceId: string,
  kind: InternalAssetTargetKind,
  targetId: string,
  targetUserId: string,
  actor: AuditActor,
): Promise<boolean> => {
  await requireAssetTarget(db, workspaceId, kind, targetId);
  const target = internalAssetTarget(kind);
  const deleted = await db.prepare(
    `DELETE FROM internal_asset_shares
     WHERE ${target.column} = ? AND workspace_id = ? AND target_user_id = ?`,
  ).bind(targetId, workspaceId, targetUserId).run();
  if ((deleted.meta?.changes ?? 0) === 0) return false;

  await audit(
    db,
    actor.actorType,
    actor.actorId,
    `${target.auditPrefix}.revoke`,
    target.entityType,
    targetId,
    { targetUserId },
  );
  return true;
};

type BatchInternalShareTargetRow = {
  kind: InternalShareBatchTarget["kind"];
  target_id: string;
  target_exists: number;
  share_id: string | null;
  created_by: string | null;
  permission: InternalSharePermission | null;
  expires_at: string | null;
  track_views: number | null;
  show_location: number | null;
};

const batchTargetKey = (target: Pick<InternalShareBatchTarget, "kind" | "targetId">) =>
  `${target.kind}:${target.targetId}`;

const batchTargetMeta = (kind: InternalShareBatchTarget["kind"]) => {
  if (kind === "memo") {
    return {
      table: "internal_memo_shares",
      column: "memo_id",
      entityType: "memo",
      grantAction: "internal_memo_share.grant",
      revokeAction: "internal_memo_share.revoke",
      createPrefix: "ish",
    } as const;
  }
  if (kind === "notebook") {
    return {
      table: "internal_notebook_shares",
      column: "notebook_id",
      entityType: "notebook",
      grantAction: "internal_notebook_share.grant",
      revokeAction: "internal_notebook_share.revoke",
      createPrefix: "inb",
    } as const;
  }
  return {
    table: "internal_asset_shares",
    column: kind === "resource" ? "resource_id" : "folder_id",
    entityType: kind === "resource" ? "resource" : "resource_folder",
    grantAction: kind === "resource" ? "internal_resource_share.grant" : "internal_folder_share.grant",
    revokeAction: kind === "resource" ? "internal_resource_share.revoke" : "internal_folder_share.revoke",
    createPrefix: "ias",
  } as const;
};

type BatchInternalSharesInput =
  | (InternalShareGrantInput & { action: "grant" })
  | (InternalShareRevokeInput & { action: "revoke" });
export const batchInternalShares = async (
  db: DatabaseAdapter,
  workspaceId: string,
  currentUserId: string,
  input: BatchInternalSharesInput,
  actor: AuditActor,
): Promise<InternalShareBatchResponse> => {
  const targets = [...new Map(input.targets.map((target) => [batchTargetKey(target), target])).values()];
  if (targets.length === 0) return { changed: 0, skipped: 0, results: [] };
  const recipient = input.action === "grant"
    ? await resolveRecipientUser(db, currentUserId, workspaceId, input)
    : await db.prepare("SELECT id FROM users WHERE id = ? AND is_disabled = 0")
      .bind(input.userId ?? "").first<{ id: string }>();
  if (!recipient) throw new AppError("not_found", "Target user not found or disabled", 404);

  const rows = await db.prepare(
    `WITH requested(kind, target_id) AS (
       SELECT json_extract(value, '$.kind'), json_extract(value, '$.targetId')
       FROM json_each(?)
     )
     SELECT q.kind, q.target_id,
            CASE q.kind
              WHEN 'memo' THEN m.id IS NOT NULL
              WHEN 'notebook' THEN n.id IS NOT NULL
              WHEN 'resource' THEN r.id IS NOT NULL
              WHEN 'folder' THEN f.id IS NOT NULL
              ELSE 0
            END AS target_exists,
            COALESCE(ims.id, ins.id, ias.id) AS share_id,
            COALESCE(ims.created_by, ins.created_by, ias.created_by) AS created_by,
            COALESCE(ims.permission, ins.permission, ias.permission) AS permission,
            COALESCE(ims.expires_at, ins.expires_at, ias.expires_at) AS expires_at,
            COALESCE(ims.track_views, ins.track_views, ias.track_views) AS track_views,
            COALESCE(ims.show_location, ins.show_location, ias.show_location) AS show_location
     FROM requested q
     LEFT JOIN memos m
       ON q.kind = 'memo' AND m.id = q.target_id AND m.workspace_id = ? AND m.is_deleted = 0
     LEFT JOIN internal_memo_shares ims
       ON q.kind = 'memo' AND ims.memo_id = q.target_id AND ims.workspace_id = ? AND ims.target_user_id = ?
     LEFT JOIN notebooks n
       ON q.kind = 'notebook' AND n.id = q.target_id AND n.workspace_id = ? AND n.is_deleted = 0
     LEFT JOIN internal_notebook_shares ins
       ON q.kind = 'notebook' AND ins.notebook_id = q.target_id AND ins.workspace_id = ? AND ins.target_user_id = ?
     LEFT JOIN resources r
       ON q.kind = 'resource' AND r.id = q.target_id AND r.workspace_id = ? AND r.is_deleted = 0
     LEFT JOIN resource_folders f
       ON q.kind = 'folder' AND f.id = q.target_id AND f.workspace_id = ? AND f.deleted_at IS NULL
     LEFT JOIN internal_asset_shares ias
       ON ias.workspace_id = ? AND ias.target_user_id = ?
      AND ((q.kind = 'resource' AND ias.resource_id = q.target_id)
        OR (q.kind = 'folder' AND ias.folder_id = q.target_id))`,
  ).bind(
    JSON.stringify(targets),
    workspaceId,
    workspaceId,
    recipient.id,
    workspaceId,
    workspaceId,
    recipient.id,
    workspaceId,
    workspaceId,
    workspaceId,
    recipient.id,
  ).all<BatchInternalShareTargetRow>();
  const stateByKey = new Map(rows.results.map((row) => [batchTargetKey({
    kind: row.kind,
    targetId: row.target_id,
  }), row]));
  if (rows.results.some((row) => row.share_id && row.created_by && row.created_by !== currentUserId)) {
    throw new AppError("forbidden", "You can only manage shares you created", 403);
  }

  const expiresAt = input.action === "grant" ? normalizeInternalShareExpiry(input.expiresAt) : null;
  const permission = input.action === "grant" ? input.permission ?? "read" : "read";
  const trackViews = input.action === "grant" ? input.trackViews ?? false : false;
  const showLocation = input.action === "grant" ? input.showLocation ?? true : true;
  const now = isoNow();
  const statements: ReturnType<DatabaseAdapter["prepare"]>[] = [];
  const results: InternalShareBatchResponse["results"] = [];

  for (const target of targets) {
    const key = batchTargetKey(target);
    const state = stateByKey.get(key);
    if (!state?.target_exists) {
      results.push({ ...target, status: "missing", targetKey: key });
      continue;
    }
    if (input.action === "revoke") {
      if (!state.share_id) {
        results.push({ ...target, status: "skipped", targetKey: key });
        continue;
      }
      const meta = batchTargetMeta(target.kind);
      statements.push(db.prepare(`DELETE FROM ${meta.table} WHERE id = ? AND workspace_id = ?`)
        .bind(state.share_id, workspaceId));
      statements.push(auditStatement(
        db,
        actor.actorType,
        actor.actorId,
        meta.revokeAction,
        meta.entityType,
        target.targetId,
        { targetUserId: recipient.id },
      ));
      results.push({ ...target, status: "revoked", targetKey: key });
      continue;
    }

    const unchanged = state.share_id
      && state.permission === permission
      && state.expires_at === expiresAt
      && state.track_views === Number(trackViews)
      && state.show_location === Number(showLocation);
    if (unchanged) {
      results.push({ ...target, status: "skipped", targetKey: key });
      continue;
    }

    const meta = batchTargetMeta(target.kind);
    if (state.share_id) {
      statements.push(db.prepare(
        `UPDATE ${meta.table}
         SET permission = ?, expires_at = ?, track_views = ?, show_location = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ?`,
      ).bind(
        permission,
        expiresAt,
        Number(trackViews),
        Number(showLocation),
        now,
        state.share_id,
        workspaceId,
      ));
    } else if (target.kind === "resource" || target.kind === "folder") {
      statements.push(db.prepare(
        `INSERT INTO internal_asset_shares (
           id, workspace_id, resource_id, folder_id, target_user_id, permission,
           expires_at, track_views, show_location, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        createId(meta.createPrefix),
        workspaceId,
        target.kind === "resource" ? target.targetId : null,
        target.kind === "folder" ? target.targetId : null,
        recipient.id,
        permission,
        expiresAt,
        Number(trackViews),
        Number(showLocation),
        actor.actorId,
        now,
        now,
      ));
    } else {
      statements.push(db.prepare(
        `INSERT INTO ${meta.table} (
           id, ${meta.column}, workspace_id, target_user_id, permission,
           expires_at, track_views, show_location, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        createId(meta.createPrefix),
        target.targetId,
        workspaceId,
        recipient.id,
        permission,
        expiresAt,
        Number(trackViews),
        Number(showLocation),
        actor.actorId,
        now,
        now,
      ));
    }
    statements.push(auditStatement(
      db,
      actor.actorType,
      actor.actorId,
      meta.grantAction,
      meta.entityType,
      target.targetId,
      { targetUserId: recipient.id, permission, expiresAt, trackViews, showLocation },
    ));
    results.push({ ...target, status: "granted", targetKey: key });
  }

  if (statements.length > 0) await db.batch(statements);
  const changed = results.filter((item) => item.status === "granted" || item.status === "revoked").length;
  return {
    changed,
    skipped: results.length - changed,
    results,
  };
};

export const getSharedWithMeAssetResourceRow = async (
  db: DatabaseAdapter,
  targetUserId: string,
  viewerWorkspaceId: string,
  resourceId: string,
): Promise<ResourceRow | null> => {
  const row = await db.prepare(
    `SELECT r.id, r.public_code, r.workspace_id, r.folder_id, r.memo_id, r.original_memo_id, r.bucket_name,
            r.object_key, r.storage_config_id, r.kind, r.asset_category, r.mime_type,
            r.filename, r.name_key, r.byte_size, r.sha256, r.width, r.height, r.revision,
            r.created_at, r.updated_at, r.is_deleted
     FROM resources r
     INNER JOIN users tu ON tu.id = ?
     WHERE r.id = ? AND r.is_deleted = 0 AND tu.is_disabled = 0
       AND r.workspace_id <> ?
       AND (
         EXISTS (
           SELECT 1 FROM internal_asset_shares ias
           WHERE ias.resource_id = r.id
             AND ias.workspace_id = r.workspace_id
             AND ias.target_user_id = ?
             AND (ias.expires_at IS NULL OR ias.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         )
         OR EXISTS (
           WITH RECURSIVE ancestors(id, parent_id, workspace_id, depth) AS (
             SELECT f.id, f.parent_id, f.workspace_id, 0
             FROM resource_folders f
             WHERE f.id = r.folder_id AND f.workspace_id = r.workspace_id AND f.deleted_at IS NULL
             UNION
             SELECT p.id, p.parent_id, p.workspace_id, a.depth + 1
             FROM resource_folders p
             INNER JOIN ancestors a ON p.id = a.parent_id AND p.workspace_id = a.workspace_id
             WHERE p.deleted_at IS NULL AND a.depth < ${MAX_NOTEBOOK_DEPTH}
           )
           SELECT 1
           FROM ancestors a
           INNER JOIN internal_asset_shares ias
             ON ias.folder_id = a.id
             AND ias.workspace_id = a.workspace_id
             AND ias.target_user_id = ?
            AND (ias.expires_at IS NULL OR ias.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         )
       )
     LIMIT 1`,
  ).bind(targetUserId, resourceId, viewerWorkspaceId, targetUserId, targetUserId).first<ResourceRow>();
  return row ?? null;
};
const MAX_SHARED_ASSET_FOLDER_DEPTH = 64;

type SharedAssetFolderRow = {
  id: string;
  workspace_id: string;
  parent_id: string | null;
  name: string;
  revision: number;
  created_at: string;
  updated_at: string;
};

type SharedAssetFolderAccessRow = SharedAssetFolderRow & {
  share_root_folder_id: string;
  show_location: number;
};

type SharedAssetFolderCountRow = {
  id: string;
  parent_id: string | null;
  depth: number;
  direct_file_count: number;
};

type SharedAssetListRow = {
  result_id: string;
  target_type: "resource" | "folder";
  target_id: string;
  share_id: string;
  shared_at: string;
  owner_user_id: string;
  owner_username: string;
  owner_display_name: string | null;
  path_folder_id: string | null;
  resource_id: string | null;
  resource_public_code: string | null;
  resource_workspace_id: string | null;
  resource_folder_id: string | null;
  resource_memo_id: string | null;
  resource_original_memo_id: string | null;
  resource_bucket_name: string | null;
  resource_object_key: string | null;
  resource_storage_config_id: string | null;
  resource_kind: ResourceRow["kind"] | null;
  resource_asset_category: ResourceRow["asset_category"] | null;
  resource_mime_type: string | null;
  resource_filename: string | null;
  resource_name_key: string | null;
  resource_byte_size: number | null;
  resource_sha256: string | null;
  resource_width: number | null;
  resource_height: number | null;
  resource_revision: number | null;
  resource_created_at: string | null;
  resource_updated_at: string | null;
  resource_is_deleted: number | null;
  folder_record_id: string | null;
  folder_workspace_id: string | null;
  folder_parent_id: string | null;
  folder_name: string | null;
  folder_revision: number | null;
  folder_created_at: string | null;
  folder_updated_at: string | null;
};


const getSharedWithMeAssetFolderRow = async (
  db: DatabaseAdapter,
  targetUserId: string,
  viewerWorkspaceId: string,
  folderId: string,
): Promise<SharedAssetFolderAccessRow | null> => db.prepare(
  `WITH RECURSIVE ancestors(id, parent_id, workspace_id, depth) AS (
     SELECT f0.id, f0.parent_id, f0.workspace_id, 0
     FROM resource_folders f0
     WHERE f0.id = ? AND f0.workspace_id <> ? AND f0.deleted_at IS NULL
     UNION ALL
     SELECT p.id, p.parent_id, p.workspace_id, a.depth + 1
     FROM resource_folders p
     INNER JOIN ancestors a ON p.id = a.parent_id AND p.workspace_id = a.workspace_id
     WHERE p.deleted_at IS NULL AND a.depth < ${MAX_SHARED_ASSET_FOLDER_DEPTH}
   )
   SELECT f.id, f.workspace_id, f.parent_id, f.name, f.revision, f.created_at, f.updated_at,
          a.id AS share_root_folder_id, ias.show_location
   FROM resource_folders f
   INNER JOIN users tu ON tu.id = ? AND tu.is_disabled = 0
   INNER JOIN ancestors a ON a.workspace_id = f.workspace_id
   INNER JOIN internal_asset_shares ias
     ON ias.folder_id = a.id
    AND ias.workspace_id = a.workspace_id
    AND ias.target_user_id = ?
    AND (ias.expires_at IS NULL OR ias.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
   WHERE f.id = ? AND f.workspace_id <> ? AND f.deleted_at IS NULL
   ORDER BY a.depth ASC, ias.updated_at DESC
   LIMIT 1`,
).bind(folderId, viewerWorkspaceId, targetUserId, targetUserId, folderId, viewerWorkspaceId)
  .first<SharedAssetFolderAccessRow>();

const clipSharedFolderPath = <T extends { id: string }>(path: T[], rootId: string | null | undefined) => {
  if (!rootId) return [];
  const rootIndex = path.findIndex((item) => item.id === rootId);
  return rootIndex >= 0 ? path.slice(rootIndex) : [];
};

export const listSharedWithMeAssets = async (
  db: DatabaseAdapter,
  targetUserId: string,
  viewerWorkspaceId: string,
  input: {
    cursor?: string | null;
    limit?: number;
    query?: string | null;
    sharedFrom?: string | null;
    sharedTo?: string | null;
  } = {},
): Promise<{ assets: SharedWithMeAsset[]; nextCursor: string | null }> => {
  const limit = clampNumber(input.limit ?? 60, 1, 100);
  const cursor = decodeCursor(input.cursor ?? undefined);
  const searchPattern = input.query?.trim()
    ? `%${escapeLike(input.query.trim())}%`
    : null;
  const sharedFrom = input.sharedFrom?.trim() || null;
  const sharedTo = input.sharedTo?.trim() || null;
  const sharedAssetFilter = (nameColumn: "r.filename" | "f.name") => {
    const conditions = [
      "s.target_user_id = ?",
      "s.workspace_id <> ?",
      nameColumn === "r.filename" ? "s.resource_id IS NOT NULL" : "s.folder_id IS NOT NULL",
    ];
    const binds: Array<string | number> = [targetUserId, viewerWorkspaceId];
    if (searchPattern) {
      conditions.push(
        `(lower(COALESCE(${nameColumn}, '')) LIKE lower(?) ESCAPE '\\'
          OR lower(u.username) LIKE lower(?) ESCAPE '\\'
          OR lower(COALESCE(u.display_name, '')) LIKE lower(?) ESCAPE '\\')`,
      );
      binds.push(searchPattern, searchPattern, searchPattern);
    }
    if (sharedFrom) {
      conditions.push("s.created_at >= ?");
      binds.push(sharedFrom);
    }
    if (sharedTo) {
      conditions.push("s.created_at < ?");
      binds.push(sharedTo);
    }
    return { where: conditions.join(" AND "), binds };
  };
  const resourceFilter = sharedAssetFilter("r.filename");
  const folderFilter = sharedAssetFilter("f.name");
  const sharedFolderConditions = [
    "s.target_user_id = ?",
    "s.workspace_id <> ?",
    "s.folder_id IS NOT NULL",
  ];
  const sharedFolderBinds: Array<string | number> = [targetUserId, viewerWorkspaceId];
  if (sharedFrom) {
    sharedFolderConditions.push("s.created_at >= ?");
    sharedFolderBinds.push(sharedFrom);
  }
  if (sharedTo) {
    sharedFolderConditions.push("s.created_at < ?");
    sharedFolderBinds.push(sharedTo);
  }
  const nestedFilter = searchPattern
    ? "lower(COALESCE(r.filename, '')) LIKE lower(?) ESCAPE '\\'"
    : "0 = 1";
  const cursorClause = cursor
    ? "AND (shared_at < ? OR (shared_at = ? AND result_id < ?))"
    : "";
  const binds: Array<string | number> = [
    ...resourceFilter.binds,
    ...folderFilter.binds,
    ...(searchPattern ? sharedFolderBinds : []),
    ...(searchPattern ? [searchPattern] : []),
    ...(cursor ? [cursor.updatedAt, cursor.updatedAt, cursor.id] : []),
    limit + 1,
  ];
  const nestedCtes = searchPattern
    ? `,
       shared_folder_roots AS (
         SELECT s.id AS share_id, s.created_at AS shared_at,
                u.id AS owner_user_id, u.username AS owner_username,
                u.display_name AS owner_display_name, f.workspace_id, f.id AS folder_id
         FROM internal_asset_shares s
         INNER JOIN users tu ON tu.id = s.target_user_id AND tu.is_disabled = 0
         INNER JOIN users u ON u.id = s.created_by AND u.is_disabled = 0
         INNER JOIN resource_folders f
           ON f.id = s.folder_id AND f.workspace_id = s.workspace_id AND f.deleted_at IS NULL
         WHERE ${sharedFolderConditions.join(" AND ")}
       ),
       folder_tree(
         share_id, shared_at, owner_user_id, owner_username, owner_display_name,
         workspace_id, root_folder_id, folder_id, depth
       ) AS (
         SELECT share_id, shared_at, owner_user_id, owner_username, owner_display_name,
                workspace_id, folder_id, folder_id, 0
         FROM shared_folder_roots
         UNION ALL
         SELECT ft.share_id, ft.shared_at, ft.owner_user_id, ft.owner_username, ft.owner_display_name,
                ft.workspace_id, ft.root_folder_id, child.id, ft.depth + 1
         FROM folder_tree ft
         INNER JOIN resource_folders child
           ON child.parent_id = ft.folder_id AND child.workspace_id = ft.workspace_id
         WHERE child.deleted_at IS NULL AND ft.depth < ${MAX_SHARED_ASSET_FOLDER_DEPTH}
       ),
       nested_resource_hits AS (
         SELECT 'resource' AS target_type, 1 AS source_rank,
                ft.share_id || ':' || r.id AS result_id, r.id AS target_id,
                ft.share_id, ft.shared_at,
                ft.owner_user_id, ft.owner_username, ft.owner_display_name,
                r.folder_id AS path_folder_id,
                r.id AS resource_id, r.public_code AS resource_public_code,
                r.workspace_id AS resource_workspace_id, r.folder_id AS resource_folder_id,
                r.memo_id AS resource_memo_id, r.original_memo_id AS resource_original_memo_id,
                r.bucket_name AS resource_bucket_name, r.object_key AS resource_object_key,
                r.storage_config_id AS resource_storage_config_id, r.kind AS resource_kind,
                r.asset_category AS resource_asset_category, r.mime_type AS resource_mime_type,
                r.filename AS resource_filename, r.name_key AS resource_name_key,
                r.byte_size AS resource_byte_size, r.sha256 AS resource_sha256,
                r.width AS resource_width, r.height AS resource_height,
                r.revision AS resource_revision, r.created_at AS resource_created_at,
                r.updated_at AS resource_updated_at, r.is_deleted AS resource_is_deleted,
                NULL AS folder_record_id, NULL AS folder_workspace_id,
                NULL AS folder_parent_id, NULL AS folder_name,
                NULL AS folder_revision, NULL AS folder_created_at, NULL AS folder_updated_at
         FROM folder_tree ft
         INNER JOIN resources r
           ON r.workspace_id = ft.workspace_id AND r.folder_id = ft.folder_id AND r.is_deleted = 0
         WHERE ${nestedFilter}
       )`
    : "";
  const nestedCandidates = searchPattern
    ? `UNION ALL
       SELECT * FROM nested_resource_hits`
    : "";
  const rows = await db.prepare(
    `WITH RECURSIVE
       direct_resource_hits AS (
         SELECT 'resource' AS target_type, 0 AS source_rank,
                s.id AS result_id, r.id AS target_id, s.id AS share_id, s.created_at AS shared_at,
                u.id AS owner_user_id, u.username AS owner_username,
                u.display_name AS owner_display_name, r.folder_id AS path_folder_id,
                r.id AS resource_id, r.public_code AS resource_public_code,
                r.workspace_id AS resource_workspace_id, r.folder_id AS resource_folder_id,
                r.memo_id AS resource_memo_id, r.original_memo_id AS resource_original_memo_id,
                r.bucket_name AS resource_bucket_name, r.object_key AS resource_object_key,
                r.storage_config_id AS resource_storage_config_id, r.kind AS resource_kind,
                r.asset_category AS resource_asset_category, r.mime_type AS resource_mime_type,
                r.filename AS resource_filename, r.name_key AS resource_name_key,
                r.byte_size AS resource_byte_size, r.sha256 AS resource_sha256,
                r.width AS resource_width, r.height AS resource_height,
                r.revision AS resource_revision, r.created_at AS resource_created_at,
                r.updated_at AS resource_updated_at, r.is_deleted AS resource_is_deleted,
                NULL AS folder_record_id, NULL AS folder_workspace_id,
                NULL AS folder_parent_id, NULL AS folder_name,
                NULL AS folder_revision, NULL AS folder_created_at, NULL AS folder_updated_at
         FROM internal_asset_shares s
         INNER JOIN users tu ON tu.id = s.target_user_id AND tu.is_disabled = 0
         INNER JOIN users u ON u.id = s.created_by AND u.is_disabled = 0
         INNER JOIN resources r
           ON r.id = s.resource_id AND r.workspace_id = s.workspace_id AND r.is_deleted = 0
         WHERE ${resourceFilter.where}
       ),
       direct_folder_hits AS (
         SELECT 'folder' AS target_type, 0 AS source_rank,
                s.id AS result_id, f.id AS target_id, s.id AS share_id, s.created_at AS shared_at,
                u.id AS owner_user_id, u.username AS owner_username,
                u.display_name AS owner_display_name, f.id AS path_folder_id,
                NULL AS resource_id, NULL AS resource_public_code,
                NULL AS resource_workspace_id, NULL AS resource_folder_id,
                NULL AS resource_memo_id, NULL AS resource_original_memo_id,
                NULL AS resource_bucket_name, NULL AS resource_object_key,
                NULL AS resource_storage_config_id, NULL AS resource_kind,
                NULL AS resource_asset_category, NULL AS resource_mime_type,
                NULL AS resource_filename, NULL AS resource_name_key,
                NULL AS resource_byte_size, NULL AS resource_sha256,
                NULL AS resource_width, NULL AS resource_height,
                NULL AS resource_revision, NULL AS resource_created_at,
                NULL AS resource_updated_at, NULL AS resource_is_deleted,
                f.id AS folder_record_id, f.workspace_id AS folder_workspace_id,
                f.parent_id AS folder_parent_id, f.name AS folder_name,
                f.revision AS folder_revision, f.created_at AS folder_created_at,
                f.updated_at AS folder_updated_at
         FROM internal_asset_shares s
         INNER JOIN users tu ON tu.id = s.target_user_id AND tu.is_disabled = 0
         INNER JOIN users u ON u.id = s.created_by AND u.is_disabled = 0
         INNER JOIN resource_folders f
           ON f.id = s.folder_id AND f.workspace_id = s.workspace_id AND f.deleted_at IS NULL
         WHERE ${folderFilter.where}
       )${nestedCtes},
       candidate_hits AS (
         SELECT * FROM direct_resource_hits
         UNION ALL
         SELECT * FROM direct_folder_hits
         ${nestedCandidates}
       ),
       ranked_hits AS (
         SELECT candidate_hits.*,
                ROW_NUMBER() OVER (
                  PARTITION BY target_type, target_id
                  ORDER BY source_rank ASC, shared_at DESC, share_id DESC, result_id DESC
                ) AS hit_rank
         FROM candidate_hits
       )
     SELECT result_id, target_type, target_id, share_id, shared_at,
            owner_user_id, owner_username, owner_display_name, path_folder_id,
            resource_id, resource_public_code, resource_workspace_id, resource_folder_id,
            resource_memo_id, resource_original_memo_id, resource_bucket_name,
            resource_object_key, resource_storage_config_id, resource_kind,
            resource_asset_category, resource_mime_type, resource_filename,
            resource_name_key, resource_byte_size, resource_sha256, resource_width,
            resource_height, resource_revision, resource_created_at, resource_updated_at,
            resource_is_deleted, folder_record_id, folder_workspace_id, folder_parent_id,
            folder_name, folder_revision, folder_created_at, folder_updated_at
     FROM ranked_hits
     WHERE hit_rank = 1
       ${cursorClause}
     ORDER BY shared_at DESC, result_id DESC
     LIMIT ?`,
  ).bind(...binds).all<SharedAssetListRow>();

  const page = rows.results.slice(0, limit);
  const last = page.at(-1);
  const shareIds = Array.from(new Set(page.map((row) => row.share_id).filter(Boolean)));
  const shareRows = shareIds.length > 0
    ? await db.prepare(
      `SELECT id, permission, expires_at, view_count, last_viewed_at,
              track_views, show_location, resource_id, folder_id
       FROM internal_asset_shares
       WHERE id IN (SELECT value FROM json_each(?))`,
    ).bind(JSON.stringify(shareIds)).all<{
      id: string;
      permission: InternalSharePermission;
      expires_at: string | null;
      view_count: number;
      last_viewed_at: string | null;
      track_views: number;
      show_location: number;
      resource_id: string | null;
      folder_id: string | null;
    }>()
    : { results: [] };
  const shareMeta = new Map(shareRows.results.map((row) => [row.id, row]));
  const paths = await getResourceFolderBreadcrumbs(
    db,
    page.flatMap((row) => row.path_folder_id ? [row.path_folder_id] : []),
  );

  const assets = page.map<SharedWithMeAsset>((row) => {
    const share = shareMeta.get(row.share_id);
    const owner = {
      id: row.owner_user_id,
      username: row.owner_username,
      displayName: row.owner_display_name,
    };
    const fullPath = row.path_folder_id ? paths.get(row.path_folder_id) ?? [] : [];
    const path = share?.show_location === 0
      ? clipSharedFolderPath(fullPath, share.folder_id)
      : fullPath;
    if (row.target_type === "folder") {
      return {
        id: row.result_id,
        targetType: "folder",
        resourceId: null,
        folderId: row.target_id,
        name: row.folder_name ?? row.target_id,
        path,
        shareId: row.share_id,
        owner,
        sharedAt: row.shared_at,
        trackViews: share?.track_views === 1,
        showLocation: share?.show_location !== 0,
        ...internalShareCapabilities(share?.permission ?? "read", share?.expires_at ?? null),
        resource: null,
        folder: mapResourceFolder({
          id: row.folder_record_id!,
          workspace_id: row.folder_workspace_id!,
          parent_id: row.folder_parent_id,
          name: row.folder_name!,
          revision: row.folder_revision!,
          created_at: row.folder_created_at!,
          updated_at: row.folder_updated_at!,
        }),
      };
    }
    const resourceRow: ResourceRow = {
      id: row.resource_id!,
      public_code: row.resource_public_code!,
      workspace_id: row.resource_workspace_id!,
      folder_id: row.resource_folder_id!,
      memo_id: row.resource_memo_id,
      original_memo_id: row.resource_original_memo_id,
      bucket_name: row.resource_bucket_name!,
      object_key: row.resource_object_key!,
      storage_config_id: row.resource_storage_config_id!,
      kind: row.resource_kind!,
      asset_category: row.resource_asset_category!,
      mime_type: row.resource_mime_type,
      filename: row.resource_filename,
      name_key: row.resource_name_key!,
      byte_size: row.resource_byte_size!,
      sha256: row.resource_sha256,
      width: row.resource_width,
      height: row.resource_height,
      revision: row.resource_revision!,
      created_at: row.resource_created_at!,
      updated_at: row.resource_updated_at!,
      is_deleted: row.resource_is_deleted ?? 0,
    };
    return {
      id: row.result_id,
      targetType: "resource",
      resourceId: row.target_id,
      folderId: null,
      name: row.resource_filename ?? row.target_id,
      path,
      shareId: row.share_id,
      owner,
      sharedAt: row.shared_at,
      trackViews: share?.track_views === 1,
      showLocation: share?.show_location !== 0,
      ...internalShareCapabilities(share?.permission ?? "read", share?.expires_at ?? null),
      resource: mapResource(resourceRow),
      folder: null,
    };
  });
  return {
    assets,
    nextCursor: rows.results.length > limit && last
      ? encodeCursor(last.shared_at, last.result_id)
      : null,
  };
};

export const listSharedWithMeAssetFolderItems = async (
  db: DatabaseAdapter,
  input: {
    userId: string;
    viewerWorkspaceId: string;
    folderId: string;
    category?: "image" | "document" | "other" | null;
    query?: string | null;
    cursor?: string | null;
    limit?: number;
    includeRecursiveCounts?: boolean;
  },
): Promise<ResourceFolderItemsResponse> => {
  const folder = await getSharedWithMeAssetFolderRow(
    db,
    input.userId,
    input.viewerWorkspaceId,
    input.folderId,
  );
  if (!folder) throw new AppError("not_found", "Shared attachment folder not found", 404);

  const limit = clampNumber(input.limit ?? 60, 1, 100);
  const cursor = decodeCursor(input.cursor ?? undefined);
  const conditions = ["r.workspace_id = ?", "r.folder_id = ?", "r.is_deleted = 0"];
  const binds: Array<string | number> = [folder.workspace_id, folder.id];
  if (input.category) {
    conditions.push("r.asset_category = ?");
    binds.push(input.category);
  }
  if (input.query?.trim()) {
    conditions.push("lower(COALESCE(r.filename, '')) LIKE ?");
    binds.push(`%${input.query.trim().toLowerCase()}%`);
  }
  if (cursor) {
    conditions.push("(r.created_at < ? OR (r.created_at = ? AND r.id < ?))");
    binds.push(cursor.updatedAt, cursor.updatedAt, cursor.id);
  }

  const [folders, rows, fullBreadcrumb, recursiveCounts] = await Promise.all([
    db.prepare(
      `SELECT id, workspace_id, parent_id, name, revision, created_at, updated_at
       FROM resource_folders
       WHERE workspace_id = ? AND parent_id = ? AND deleted_at IS NULL
       ORDER BY name_key ASC, id ASC`,
    ).bind(folder.workspace_id, folder.id).all<SharedAssetFolderRow>(),
    db.prepare(
      `SELECT r.id, r.public_code, r.workspace_id, r.folder_id, r.memo_id, r.original_memo_id, r.bucket_name,
              r.object_key, r.storage_config_id, r.kind, r.asset_category, r.mime_type,
              r.filename, r.name_key, r.byte_size, r.sha256, r.width, r.height, r.revision,
              r.created_at, r.updated_at, m.title AS memo_title, m.excerpt AS memo_excerpt,
              m.is_deleted AS memo_is_deleted
       FROM resources r
       LEFT JOIN memos m ON m.id = r.memo_id
       WHERE ${conditions.join(" AND ")}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ?`,
    ).bind(...binds, limit + 1).all<ResourceListRow>(),
    getResourceFolderBreadcrumb(db, folder.workspace_id, folder.id),
    input.includeRecursiveCounts
      ? db.prepare(
        `WITH RECURSIVE subtree(id, parent_id, depth) AS (
           SELECT id, parent_id, 0
           FROM resource_folders
           WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL
           UNION ALL
           SELECT child.id, child.parent_id, subtree.depth + 1
           FROM resource_folders child
           INNER JOIN subtree ON child.parent_id = subtree.id
           WHERE child.workspace_id = ? AND child.deleted_at IS NULL AND subtree.depth < 64
         )
         SELECT subtree.id, subtree.parent_id, subtree.depth,
                COUNT(resources.id) AS direct_file_count
         FROM subtree
         LEFT JOIN resources
           ON resources.folder_id = subtree.id
          AND resources.workspace_id = ?
          AND resources.is_deleted = 0
         GROUP BY subtree.id, subtree.parent_id, subtree.depth`,
      ).bind(folder.id, folder.workspace_id, folder.workspace_id, folder.workspace_id)
        .all<SharedAssetFolderCountRow>()
      : Promise.resolve(null),
  ]);
  const breadcrumb = folder.show_location === 0
    ? clipSharedFolderPath(fullBreadcrumb, folder.share_root_folder_id)
    : fullBreadcrumb;
  const page = rows.results.slice(0, limit);
  const last = page[page.length - 1];
  const rootFolder = mapResourceFolder(folder);
  const counts = new Map(recursiveCounts?.results.map((row) => [row.id, {
    fileCount: row.direct_file_count,
    folderCount: 0,
    parentId: row.parent_id,
    depth: row.depth,
  }]) ?? []);
  if (counts.size > 0) {
    const ordered = [...counts.entries()].sort((left, right) => right[1].depth - left[1].depth);
    for (const [, count] of ordered) {
      if (!count.parentId) continue;
      const parent = counts.get(count.parentId);
      if (!parent) continue;
      parent.fileCount += count.fileCount;
      parent.folderCount += count.folderCount + 1;
    }
    const root = counts.get(folder.id);
    if (root) {
      rootFolder.recursiveFileCount = root.fileCount;
      rootFolder.recursiveFolderCount = root.folderCount;
    }
  }
  const childFolders = folders.results.map((child) => {
    const count = counts.get(child.id);
    return {
      ...mapResourceFolder(child),
      ...(count ? {
        recursiveFileCount: count.fileCount,
        recursiveFolderCount: count.folderCount,
      } : {}),
    };
  });
  return {
    folder: rootFolder,
    breadcrumb,
    folders: childFolders,
    resources: page.map(mapResourceListItem),
    nextCursor: rows.results.length > limit && last
      ? encodeCursor(last.created_at, last.id)
      : null,
  };
};
export const listSharedWithMeAssetFolderSearchHits = async (
  db: DatabaseAdapter,
  input: {
    userId: string;
    viewerWorkspaceId: string;
    folderId: string;
    query?: string | null;
    limit?: number;
  },
): Promise<AssetSearchHitsResponse> => {
  // Recipients may only search folders that sit inside a share granted to them.
  const folder = await getSharedWithMeAssetFolderRow(
    db,
    input.userId,
    input.viewerWorkspaceId,
    input.folderId,
  );
  if (!folder) throw new AppError("not_found", "Shared attachment folder not found", 404);
  const query = input.query?.trim() ?? "";
  if (!query) return { hits: [] };
  const hits = await listAssetFolderSearchHits(db, {
    query,
    roots: [{ key: "root", workspaceId: folder.workspace_id, folderId: folder.id }],
    limitPerRoot: clampNumber(input.limit ?? 50, 1, 100),
  });
  return { hits: hits.get("root") ?? [] };
};
export const listSharedWithMeNotebooks = async (
  db: DatabaseAdapter,
  targetUserId: string,
  viewerWorkspaceId: string,
): Promise<SharedWithMeNotebook[]> => {
  const rows = await db.prepare(
    `WITH RECURSIVE tree(
       id, parent_id, workspace_id, name, sort_order, root_shared_notebook_id,
       share_id, permission, expires_at, track_views, show_location, shared_at,
       owner_user_id, owner_username, owner_display_name, depth
     ) AS (
       SELECT n.id, n.parent_id, n.workspace_id, n.name, n.sort_order, n.id,
              ins.id, ins.permission, ins.expires_at, ins.track_views, ins.show_location, ins.created_at,
              u.id, u.username, u.display_name, 0
       FROM internal_notebook_shares ins
       INNER JOIN users tu ON tu.id = ins.target_user_id AND tu.is_disabled = 0
       INNER JOIN notebooks n ON n.id = ins.notebook_id AND n.workspace_id = ins.workspace_id
       INNER JOIN workspace_members wm ON wm.workspace_id = ins.workspace_id
       INNER JOIN users u ON u.id = wm.user_id AND u.is_disabled = 0
       WHERE ins.target_user_id = ? AND ins.workspace_id <> ? AND n.is_deleted = 0

       UNION

       SELECT c.id, c.parent_id, c.workspace_id, c.name, c.sort_order, t.root_shared_notebook_id,
              t.share_id, t.permission, t.expires_at, t.track_views, t.show_location, t.shared_at,
              t.owner_user_id, t.owner_username, t.owner_display_name, t.depth + 1
       FROM notebooks c
       INNER JOIN tree t ON c.parent_id = t.id AND c.workspace_id = t.workspace_id
       WHERE c.is_deleted = 0 AND t.depth < ?
     )
     SELECT id, parent_id, name, sort_order, root_shared_notebook_id,
            share_id, permission, expires_at, track_views, show_location, shared_at,
            owner_user_id, owner_username, owner_display_name, depth
     FROM tree
     ORDER BY depth ASC, shared_at DESC, sort_order ASC, name ASC`,
  ).bind(targetUserId, viewerWorkspaceId, MAX_NOTEBOOK_DEPTH).all<SharedNotebookTreeRow>();

  const byId = new Map<string, SharedNotebookTreeRow>();
  for (const row of rows.results) {
    const existing = byId.get(row.id);
    if (!existing || row.depth < existing.depth || (row.depth === existing.depth && row.shared_at > existing.shared_at)) {
      byId.set(row.id, row);
    }
  }

  return Array.from(byId.values()).map((row) => ({
    id: row.id,
    name: row.name,
    parentId: row.parent_id && byId.has(row.parent_id) ? row.parent_id : null,
    rootSharedNotebookId: row.root_shared_notebook_id,
    shareId: row.share_id,
    owner: {
      id: row.owner_user_id,
      username: row.owner_username,
      displayName: row.owner_display_name,
    },
    sharedAt: row.shared_at,
    trackViews: row.track_views === 1,
    showLocation: row.show_location !== 0,
    ...internalShareCapabilities(row.permission, row.expires_at),
  }));
};

const collectSubtreeIds = (notebooks: SharedWithMeNotebook[], rootId: string): string[] => {
  if (!notebooks.some((item) => item.id === rootId)) return [];
  const childrenByParent = new Map<string, string[]>();
  for (const item of notebooks) {
    if (!item.parentId) continue;
    const list = childrenByParent.get(item.parentId) ?? [];
    list.push(item.id);
    childrenByParent.set(item.parentId, list);
  }
  const result: string[] = [];
  const queue = [rootId];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (seen.has(current)) continue;
    seen.add(current);
    result.push(current);
    for (const childId of childrenByParent.get(current) ?? []) {
      queue.push(childId);
    }
  }
  return result;
};

export const listSharedWithMeMemos = async (
  db: DatabaseAdapter,
  input: {
    userId: string;
    viewerWorkspaceId: string;
    notebookId?: string;
    directOnly?: boolean;
    query?: string;
    limit?: number;
    cursor?: string;
  },
): Promise<{ memos: SharedWithMeMemoSummary[]; nextCursor: string | null }> => {
  const limit = clampNumber(input.limit ?? DEFAULT_SHARED_MEMO_LIMIT, 1, MAX_SHARED_MEMO_LIMIT);
  const cursor = decodeCursor(input.cursor);
  const query = input.query?.trim() ?? "";

  const sharedNotebooks = await listSharedWithMeNotebooks(db, input.userId, input.viewerWorkspaceId);
  const notebookMap = new Map(sharedNotebooks.map((item) => [item.id, item]));

  let scopeClause: string;
  let scopeBinds: unknown[];
  if (input.notebookId) {
    const scopedNotebookIds = collectSubtreeIds(sharedNotebooks, input.notebookId);
    if (scopedNotebookIds.length === 0) {
      return { memos: [], nextCursor: null };
    }
    scopeClause = input.directOnly
      ? `(m.notebook_id IN (SELECT value FROM json_each(?)) AND ims.memo_id IS NOT NULL)`
      : `m.notebook_id IN (SELECT value FROM json_each(?))`;
    scopeBinds = [notebookIdsBind(scopedNotebookIds)];
  } else if (input.directOnly) {
    scopeClause = `ims.memo_id IS NOT NULL`;
    scopeBinds = [];
  } else {
    const notebookIds = sharedNotebooks.map((item) => item.id);
    scopeClause = notebookIds.length > 0
      ? `(ims.memo_id IS NOT NULL OR m.notebook_id IN (SELECT value FROM json_each(?)))`
      : `ims.memo_id IS NOT NULL`;
    scopeBinds = notebookIds.length > 0 ? [notebookIdsBind(notebookIds)] : [];
  }

  const conditions = [
    "m.is_deleted = 0",
    "n.is_deleted = 0",
    "u.is_disabled = 0",
    "tu.is_disabled = 0",
    "m.workspace_id <> ?",
    scopeClause,
  ];
  const binds: unknown[] = [input.userId, input.userId, input.viewerWorkspaceId, ...scopeBinds];

  if (cursor) {
    conditions.push("(m.updated_at < ? OR (m.updated_at = ? AND m.id < ?))");
    binds.push(cursor.updatedAt, cursor.updatedAt, cursor.id);
  }

  let ctePrefix = "";
  let searchJoin = "";
  let searchPrefixBinds: unknown[] = [];
  if (query) {
    const like = `%${escapeLike(query)}%`;
    const searchQuery = buildMemoSearchQuery(query);
    if (searchQuery.strict) {
      ctePrefix = `WITH raw_matches(memo_id) AS (
        SELECT memo_id FROM memos_fts WHERE memos_fts MATCH ?
        UNION ALL
        SELECT m.id
        FROM memo_search_documents s
        INNER JOIN memos m ON m.id = s.memo_id
        INNER JOIN memo_contents c ON c.memo_id = m.id
        WHERE s.segmented_version = 0
          AND (m.title LIKE ? ESCAPE '\\' OR c.content_text LIKE ? ESCAPE '\\' OR m.tags_json LIKE ? ESCAPE '\\')
      ),
      search_matches AS (
        SELECT DISTINCT memo_id FROM raw_matches
      ) `;
      searchJoin = "INNER JOIN search_matches sm ON sm.memo_id = m.id";
      searchPrefixBinds = [searchQuery.strict, like, like, like];
    } else {
      conditions.push("(m.title LIKE ? ESCAPE '\\' OR mc.content_text LIKE ? ESCAPE '\\' OR m.tags_json LIKE ? ESCAPE '\\')");
      binds.push(like, like, like);
    }
  }

  const sql = `${ctePrefix}
    SELECT m.id, m.notebook_id, n.name AS notebook_name, m.title, m.excerpt, m.tags_json,
           m.is_pinned, m.is_archived, m.is_deleted, m.created_at, m.updated_at, m.deleted_at,
           mc.revision, mc.content_text, mc.content_markdown,
           CASE WHEN mc.shared_table_revision IS NOT NULL THEN (
             SELECT row_count FROM ee_table_heads h
             WHERE h.workspace_id = m.workspace_id AND h.table_id = m.id
             ORDER BY h.migration_run_id DESC LIMIT 1
           ) END AS shared_table_count,
           u.id AS owner_user_id, u.username AS owner_username, u.display_name AS owner_display_name,
           ims.created_at AS direct_shared_at, ims.id AS direct_share_id,
           ims.permission AS direct_permission, ims.expires_at AS direct_expires_at,
           ims.track_views AS direct_track_views, ims.show_location AS direct_show_location,
           m.updated_at AS share_sort_at
    FROM memos m
    INNER JOIN memo_contents mc ON mc.memo_id = m.id
    INNER JOIN notebooks n ON n.id = m.notebook_id AND n.workspace_id = m.workspace_id
    INNER JOIN workspace_members wm ON wm.workspace_id = m.workspace_id
    INNER JOIN users u ON u.id = wm.user_id
    INNER JOIN users tu ON tu.id = ?
    LEFT JOIN internal_memo_shares ims ON ims.memo_id = m.id AND ims.target_user_id = ?
    ${searchJoin}
    WHERE ${conditions.join(" AND ")}
    ORDER BY m.updated_at DESC, m.id DESC
    LIMIT ?`;

  const rows = await db.prepare(sql)
    .bind(...searchPrefixBinds, ...binds, limit + 1)
    .all<SharedMemoSummaryRow>();

  const hasMore = rows.results.length > limit;
  const pageRows = hasMore ? rows.results.slice(0, limit) : rows.results;
  const last = pageRows[pageRows.length - 1];
  return {
    memos: pageRows.map((row) => mapSharedMemoSummary(row, notebookMap)),
    nextCursor: hasMore && last ? encodeCursor(last.updated_at, last.id) : null,
  };
};

const sharedAncestorCheckSql = `EXISTS (
  WITH RECURSIVE ancestors(id, parent_id, workspace_id, depth) AS (
    SELECT n.id, n.parent_id, n.workspace_id, 0
    FROM notebooks n
    WHERE n.id = m.notebook_id AND n.workspace_id = m.workspace_id AND n.is_deleted = 0
    UNION
    SELECT p.id, p.parent_id, p.workspace_id, a.depth + 1
    FROM notebooks p
    INNER JOIN ancestors a ON p.id = a.parent_id AND p.workspace_id = a.workspace_id
    WHERE p.is_deleted = 0 AND a.depth < ${MAX_NOTEBOOK_DEPTH}
  )
  SELECT 1
  FROM ancestors a
  INNER JOIN internal_notebook_shares ins
    ON ins.notebook_id = a.id AND ins.workspace_id = a.workspace_id AND ins.target_user_id = ?
    AND (ins.expires_at IS NULL OR ins.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
)`;

export const canUserReadInternallySharedMemo = async (
  db: DatabaseAdapter,
  targetUserId: string,
  viewerWorkspaceId: string,
  memoId: string,
): Promise<boolean> => {
  const row = await db.prepare(
    `SELECT 1 AS ok
     FROM memos m
     INNER JOIN notebooks n ON n.id = m.notebook_id AND n.workspace_id = m.workspace_id
     INNER JOIN workspace_members wm ON wm.workspace_id = m.workspace_id
     INNER JOIN users u ON u.id = wm.user_id
     INNER JOIN users tu ON tu.id = ?
     WHERE m.id = ? AND m.is_deleted = 0 AND n.is_deleted = 0
       AND u.is_disabled = 0 AND tu.is_disabled = 0 AND m.workspace_id <> ?
       AND (
         EXISTS (
           SELECT 1 FROM internal_memo_shares ims
           WHERE ims.memo_id = m.id AND ims.workspace_id = m.workspace_id AND ims.target_user_id = ?
             AND (ims.expires_at IS NULL OR ims.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         )
         OR ${sharedAncestorCheckSql}
       )
     LIMIT 1`,
  ).bind(targetUserId, memoId, viewerWorkspaceId, targetUserId, targetUserId).first<{ ok: number }>();
  return Boolean(row?.ok);
};

export const getSharedWithMeResourceRow = async (
  db: DatabaseAdapter,
  targetUserId: string,
  viewerWorkspaceId: string,
  resourceId: string,
): Promise<ResourceRow | null> => {
  const row = await db.prepare(
    `SELECT r.id, r.public_code, r.workspace_id, r.folder_id, r.memo_id, r.original_memo_id, r.bucket_name,
            r.object_key, r.storage_config_id, r.kind, r.asset_category, r.mime_type,
            r.filename, r.name_key, r.byte_size, r.sha256, r.width, r.height, r.revision,
            r.created_at, r.updated_at, r.is_deleted
     FROM resources r
     INNER JOIN memo_resource_references ref ON ref.resource_id = r.id
     INNER JOIN memos m ON m.id = ref.memo_id
     INNER JOIN notebooks n ON n.id = m.notebook_id AND n.workspace_id = m.workspace_id
     INNER JOIN workspace_members wm ON wm.workspace_id = m.workspace_id
     INNER JOIN users u ON u.id = wm.user_id
     INNER JOIN users tu ON tu.id = ?
     WHERE r.id = ? AND r.is_deleted = 0 AND m.is_deleted = 0 AND n.is_deleted = 0
       AND u.is_disabled = 0 AND tu.is_disabled = 0 AND m.workspace_id <> ?
       AND (
         EXISTS (
           SELECT 1 FROM internal_memo_shares ims
           WHERE ims.memo_id = m.id AND ims.workspace_id = m.workspace_id AND ims.target_user_id = ?
             AND (ims.expires_at IS NULL OR ims.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         )
         OR ${sharedAncestorCheckSql}
       )
     LIMIT 1`,
  ).bind(targetUserId, resourceId, viewerWorkspaceId, targetUserId, targetUserId).first<ResourceRow>();
  return row ?? null;
};

export const getSharedWithMeMemoDetail = async (
  db: DatabaseAdapter,
  targetUserId: string,
  viewerWorkspaceId: string,
  memoId: string,
): Promise<SharedWithMeMemoDetail | null> => {
  const row = await db.prepare(
    `SELECT m.id, m.workspace_id, m.notebook_id, n.name AS notebook_name, m.title, m.excerpt, m.tags_json,
            m.is_pinned, m.is_archived, m.is_deleted, m.created_at, m.updated_at, m.deleted_at,
            c.revision, c.content_json, c.content_markdown, c.content_text, c.content_hash,
            c.shared_table_revision, c.stored_shared_table_revision,
            m.source_memo_ids, m.merge_source_count, m.merged_into_memo_id,
            u.id AS owner_user_id, u.username AS owner_username, u.display_name AS owner_display_name,
            ims.created_at AS direct_shared_at, ims.id AS direct_share_id,
            ims.permission AS direct_permission, ims.expires_at AS direct_expires_at,
            ims.track_views AS direct_track_views, ims.show_location AS direct_show_location,
            COALESCE(
              ims.created_at,
              (
                WITH RECURSIVE ancestors(id, parent_id, workspace_id, depth) AS (
                  SELECT n0.id, n0.parent_id, n0.workspace_id, 0
                  FROM notebooks n0
                  WHERE n0.id = m.notebook_id AND n0.workspace_id = m.workspace_id AND n0.is_deleted = 0
                  UNION
                  SELECT p.id, p.parent_id, p.workspace_id, a.depth + 1
                  FROM notebooks p
                  INNER JOIN ancestors a ON p.id = a.parent_id AND p.workspace_id = a.workspace_id
                  WHERE p.is_deleted = 0 AND a.depth < ${MAX_NOTEBOOK_DEPTH}
                )
                SELECT MAX(ins.updated_at)
                FROM ancestors a
                INNER JOIN internal_notebook_shares ins
                  ON ins.notebook_id = a.id AND ins.workspace_id = a.workspace_id AND ins.target_user_id = ?
              ),
              m.updated_at
            ) AS share_sort_at
     FROM memos m
     INNER JOIN memo_contents_for_read c ON c.memo_id = m.id
     INNER JOIN notebooks n ON n.id = m.notebook_id AND n.workspace_id = m.workspace_id
     INNER JOIN workspace_members wm ON wm.workspace_id = m.workspace_id
     INNER JOIN users u ON u.id = wm.user_id
     INNER JOIN users tu ON tu.id = ?
     LEFT JOIN internal_memo_shares ims
       ON ims.memo_id = m.id AND ims.workspace_id = m.workspace_id AND ims.target_user_id = ?
     WHERE m.id = ? AND m.is_deleted = 0 AND n.is_deleted = 0
       AND u.is_disabled = 0 AND tu.is_disabled = 0 AND m.workspace_id <> ?
       AND (
         (ims.memo_id IS NOT NULL
           AND (ims.expires_at IS NULL OR ims.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
         OR ${sharedAncestorCheckSql}
       )
     LIMIT 1`,
  ).bind(
    targetUserId,
    targetUserId,
    targetUserId,
    memoId,
    viewerWorkspaceId,
    targetUserId,
  ).first<SharedMemoDetailRow>();

  if (!row) return null;
  const hydrated = await hydrateSharedMemo(db, row.workspace_id, row.id, row);
  const sharedNotebooks = await listSharedWithMeNotebooks(db, targetUserId, viewerWorkspaceId);
  const summary = mapSharedMemoSummary(hydrated, new Map(sharedNotebooks.map((item) => [item.id, item])));
  return {
    ...summary,
    shareSource: row.direct_shared_at ? "memo" : "notebook",
    sharedAt: row.direct_shared_at ?? row.share_sort_at ?? row.updated_at,
    contentJson: parseDoc(hydrated.content_json),
    contentMarkdown: hydrated.content_markdown,
    contentText: hydrated.content_text,
    contentHash: hydrated.content_hash,
    ...(hydrated.shared_table_revision != null ? { sharedTableRevision: hydrated.shared_table_revision } : {}),
    sourceMemoIds: parseJsonArray(hydrated.source_memo_ids),
    mergeSourceCount: hydrated.merge_source_count ?? 0,
    mergedIntoMemoId: hydrated.merged_into_memo_id ?? null,
  };
};
