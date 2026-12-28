import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { getPublicNotebookShareUrl } from "./ShareNotebookDialog.tsx";

const source = readFileSync(new URL("./ShareNotebookDialog.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

describe("ShareNotebookDialog public sharing controls", () => {
  test("generates notebook site and token links from an explicit public origin", () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    try {
      globalThis.window = { location: { origin: "https://notes.example.com" } };
      expect(getPublicNotebookShareUrl("token/value", "my-site", "https://public.example.com/")).toBe(
        "https://public.example.com/s/my-site",
      );
      expect(getPublicNotebookShareUrl("token/value", null, "https://public.example.com/")).toBe(
        "https://public.example.com/share/notebook/token%2Fvalue",
      );
    } finally {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else delete globalThis.window;
    }
  });

  test("does not query or create public notebook shares when the workspace disables public sharing", () => {
    expect(source).toContain('const publicSharingDisabled = session?.publicSharingEnabled === false;');
    expect(source).toContain('enabled: open && activeTab === "public" && !demoMode && !publicSharingDisabled');
    expect(source).toContain('t(session?.cloud?.isTrial ? "sharing.trialDisabled" : "sharing.instanceDisabled")');
    expect(source).toContain('session?.cloud?.isTrial && billingLink');
    expect(source).toContain('t("accountInfo.cloudUpgrade")');
  });

  test("uses the configured public share origin for notebook links", () => {
    expect(source).toContain("const publicShareOrigin = session?.publicShareOrigin ?? null;");
    expect(source).toContain("getPublicNotebookShareUrl(share.token, share.siteSlug, publicShareOrigin)");
  });
});
