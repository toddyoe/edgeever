import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { de } from "../../../../packages/shared/src/i18n/de";
import { enUS } from "../../../../packages/shared/src/i18n/en-US";
import { es } from "../../../../packages/shared/src/i18n/es";
import { fr } from "../../../../packages/shared/src/i18n/fr";
import { ja } from "../../../../packages/shared/src/i18n/ja";
import { pl } from "../../../../packages/shared/src/i18n/pl";
import { ru } from "../../../../packages/shared/src/i18n/ru";
import { zhCN } from "../../../../packages/shared/src/i18n/zh-CN";
import { zhTW } from "../../../../packages/shared/src/i18n/zh-TW";

const readSource = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), "utf8");
const assetsPaneSource = readSource("./AssetsPane.tsx");
const assetsPanePartsSource = readSource("./AssetsPaneParts.tsx");
const editorSource = readSource("./AssetTextEditor.tsx");

describe("asset text editor integration", () => {
  test("opens text resources in the local editor without changing image and PDF routing", () => {
    const openHandlerStart = assetsPaneSource.indexOf("const openResource =");
    const openHandlerEnd = assetsPaneSource.indexOf("const searchResourceMutation =", openHandlerStart);
    const openHandler = openHandlerStart >= 0 && openHandlerEnd > openHandlerStart
      ? assetsPaneSource.slice(openHandlerStart, openHandlerEnd)
      : "";
    expect(openHandler).not.toBe("");
    expect(openHandler.indexOf('resource.kind === "image"')).toBeLessThan(openHandler.indexOf("isPdfAttachment"));
    expect(openHandler.indexOf("isPdfAttachment")).toBeLessThan(openHandler.indexOf("canEditResource"));
    expect(openHandler).toContain('setTextDocument({ resource, mode: "preview" })');
    expect(openHandler).toContain('window.open(resource.url, "_blank", "noopener,noreferrer")');
    expect(assetsPaneSource).toContain("<AssetTextEditor resource={textDocument.resource}");
    expect(assetsPaneSource).toContain("initialMode={textDocument.mode}");
    expect(assetsPaneSource).toContain('setTextDocument({ resource: entry.resource, mode: "edit" })');
  });

  test("saves UTF-8 text through the server-backed editor with etag conflict protection", () => {
    expect(editorSource).toContain("repository.getEditableResourceContent(resource.id)");
    expect(editorSource).toContain("new TextEncoder().encode(value)");
    expect(editorSource).toContain("MAX_EDITABLE_TEXT_BYTES");
    expect(editorSource).toContain("repository.saveEditableResourceContent(resource.id, bytes, etagRef.current)");
    expect(editorSource).toContain("etagRef.current = result.etag");
    expect(editorSource).toContain("isAssetTextDocumentDirty(view.state, snapshot)");
  });

  test("keeps preview read-only and exposes an explicit edit mode", () => {
    expect(editorSource).toContain('initialMode = "preview"');
    expect(editorSource).toContain("createAssetTextEditorState");
    expect(editorSource).toContain("getAssetTextModeEffect(mode)");
    expect(editorSource).toContain("resolveAssetTextMode");
    expect(editorSource).toContain('onClick={() => changeMode("edit")}');
  });

  test("provides local single-file and selected-attachment downloads with visible errors", () => {
    expect(assetsPaneSource).toContain("downloadAssetFile(repository, entry.resource)");
    expect(assetsPaneSource).toContain("downloadAssetArchive(repository, selected, buildSelectionArchiveFilename())");
    expect(assetsPaneSource).toContain("assets.downloadSelected");
    expect(assetsPaneSource).toContain("assets.downloadFailed");
  });

  test("renames attachments through the local name dialog flow", () => {
    expect(assetsPaneSource).toContain("repository.renameAssetFile(dialog.resource.id, name)");
    expect(assetsPaneSource).toContain("<AssetNameDialog");
    expect(assetsPanePartsSource).toContain('t("assets.renameFile")');
    expect(assetsPanePartsSource).toContain('t("assets.renameFileDescription")');
  });

  test("guards unsaved changes across browser and in-app navigation", () => {
    expect(editorSource).toContain("beforeunload");
    expect(editorSource).toContain("useBrowserBackLayer(true, requestClose)");
    expect(editorSource).toContain("dirtyRef.current");
    expect(editorSource).toContain("<AppConfirmDialog");
    expect(editorSource).toContain('event.key === "Escape"');
  });

  test("ships matching attachment labels in every translated locale", () => {
    const keys = Object.keys(enUS.assets).sort();
    for (const catalog of [zhCN, zhTW, es, de, fr, ja, pl, ru]) {
      expect(Object.keys(catalog.assets).sort()).toEqual(keys);
      expect(catalog.assets.downloadFile).toContain("{{filename}}");
      expect(catalog.assets.downloadSelected).toContain("{{count}}");
      expect(catalog.assets.deleteSelected).toContain("{{count}}");
      expect(catalog.assets.rename).toContain("{{filename}}");
      expect(catalog.assets.renameFile.length).toBeGreaterThan(0);
      expect(catalog.assets.renameFileDescription.length).toBeGreaterThan(0);
    }
  });
});
