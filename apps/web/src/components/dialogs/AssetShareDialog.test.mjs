import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./AssetShareDialog.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("AssetShareDialog target lookup", () => {
  test("opens an unshared asset without loading the share management list", () => {
    expect(source).toContain("repository.getAssetShareForTarget(createTargetInput(lookupTarget))");
    expect(source).not.toContain("repository.listAssetShares(0, 100)");
    expect(source).toContain('(isBatch ? batchView === "overview" : !sharesQuery.isPending && !share) || sharesQuery.isError');
  });

  test("uses the target lookup cache for updates, revokes, and newly created links", () => {
    expect(source).toContain('const lookupQueryKey = ["asset-share-target", lookupTarget?.resourceId ?? null, lookupTarget?.folderId ?? null]');
    expect(source).toContain("const lookupTarget = isBatch ? resolvedTargets[0] ?? null : activeTarget;");
    expect(source).toContain('queryClient.setQueryData(["asset-share-target", updated.resourceId, updated.folderId], { share: updated })');
    expect(source).toContain('queryClient.setQueryData(["asset-share-target", share!.resourceId, share!.folderId], { share: null })');
    expect(source).toContain('["asset-share-target", preparedShare.resourceId, preparedShare.folderId]');
  });

  test("creates only missing public links during a batch request", () => {
    expect(source).toContain("createOnly: true");
    expect(source).toContain('error.code !== "asset_share_already_exists"');
    expect(source).toContain("repository.getAssetShareForTarget(createTargetInput(item))");
  });

  test("defaults public link locations to hidden and exposes the setting for management", () => {
    expect(source).toContain("const [showLocation, setShowLocation] = useState(false);");
    expect(source).toContain("setShowLocation(false);");
    expect(source).toContain("showLocation,\n          })).share;");
    expect(source).toContain('t("sharing.locationVisibility")');
    expect(source).toContain('updateMutation.mutate({ showLocation: enabled })');
  });
});
