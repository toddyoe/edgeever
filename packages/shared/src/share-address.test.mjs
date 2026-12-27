import { describe, expect, test } from "bun:test";
import {
  isLegacyMemoShareSlug,
  isResolvableMemoShareSegment,
  publicNoteRawSharePath,
  publicNoteSharePath,
} from "./share-address.ts";

describe("public note share addresses", () => {
  test("builds canonical paths without a Node-only module dependency", () => {
    expect(publicNoteSharePath("my-note")).toBe("/share/note/my-note");
    expect(publicNoteSharePath("my-note", { markdown: true })).toBe("/share/note/my-note.md");
    expect(publicNoteRawSharePath("my-note")).toBe("/share/note/my-note/raw");
  });

  test("keeps the local legacy slug rules", () => {
    expect(isLegacyMemoShareSlug("my-note")).toBe(true);
    expect(isLegacyMemoShareSlug("My-Note")).toBe(false);
    expect(isLegacyMemoShareSlug("my--note")).toBe(false);
    expect(isLegacyMemoShareSlug("notebook")).toBe(false);
  });

  test("recognizes resolvable local note segments", () => {
    expect(isResolvableMemoShareSegment("my-note")).toBe(true);
    expect(isResolvableMemoShareSegment("my--note")).toBe(false);
    expect(isResolvableMemoShareSegment("notebook")).toBe(false);
  });
});
