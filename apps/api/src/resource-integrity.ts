import type { AppContext } from "./api-context";
import { AppError } from "./app-error";
import { isoNow } from "./entity-utils";
import { sha256Stream } from "./hash-utils";
import { resolveObjectStorage } from "./object-storage";
import type { ResourceRow } from "./resource-service";

export type ResourceRowWithSha256 = ResourceRow & { sha256: string };

export const computeStoredResourceSha256 = async (
  context: AppContext,
  resource: Pick<ResourceRow, "object_key" | "storage_config_id">,
): Promise<string> => {
  const destination = await resolveObjectStorage(context.env, resource.storage_config_id);
  const object = await destination.store.get(resource.object_key);
  if (!object) throw new AppError("not_found", "Resource object not found", 404);
  return sha256Stream(object.body);
};

export const persistMissingResourceSha256 = async (
  context: AppContext,
  resource: ResourceRow,
  contentHash: string,
): Promise<ResourceRowWithSha256> => {
  if (resource.sha256 === contentHash) {
    return resource as ResourceRowWithSha256;
  }
  const now = isoNow();
  await context.env.storage.db.prepare(
    `UPDATE resources SET sha256 = ?, updated_at = ?
     WHERE id = ? AND workspace_id = ? AND is_deleted = 0 AND sha256 IS NULL`,
  ).bind(contentHash, now, resource.id, resource.workspace_id).run();
  return { ...resource, sha256: contentHash, updated_at: now };
};

export const ensureResourceSha256 = async (
  context: AppContext,
  resource: ResourceRow,
): Promise<ResourceRowWithSha256> => {
  if (resource.sha256) return resource as ResourceRowWithSha256;
  const contentHash = await computeStoredResourceSha256(context, resource);
  return persistMissingResourceSha256(context, resource, contentHash);
};

/**
 * Schedules checksum calculation without extending the caller's response path.
 * Runtimes with an ExecutionContext keep the task alive through `waitUntil`;
 * `detail` still repairs a missing checksum if the background task is lost.
 */
export const scheduleResourceSha256 = (
  context: AppContext,
  resource: ResourceRow,
) => {
  if (resource.sha256) return;

  const work = ensureResourceSha256(context, resource)
    .then(() => undefined)
    .catch((error) => {
      console.error("EdgeEver resource checksum failed", error);
    });

  try {
    const executionCtx = context.executionCtx;
    if (executionCtx && typeof executionCtx.waitUntil === "function") {
      executionCtx.waitUntil(work);
      return;
    }
  } catch {
    // Hono throws when accessing `context.executionCtx` in direct `app.request()` calls.
  }

  void work;
};
