import { expect, test, type APIRequestContext } from "@playwright/test";

const E2E_USERNAME = process.env.EDGE_EVER_E2E_USERNAME || "admin";
const E2E_PASSWORD = process.env.EDGE_EVER_E2E_PASSWORD || "admin123";

const login = async (request: APIRequestContext) => {
  const response = await request.post("/api/v1/auth/login", {
    data: { username: E2E_USERNAME, password: E2E_PASSWORD },
  });
  expect(response.ok(), `login failed: ${response.status()} ${await response.text()}`).toBe(true);
};

test("public sharing stays disabled in the note dialog with an upgrade entry", async ({ page, request }) => {
  await login(request);
  const sessionResponse = await request.get("/api/v1/auth/session");
  expect(sessionResponse.ok()).toBe(true);
  const session = await sessionResponse.json() as Record<string, unknown>;
  const notebooksResponse = await request.get("/api/v1/notebooks");
  expect(notebooksResponse.ok()).toBe(true);
  const notebooks = (await notebooksResponse.json() as { notebooks: Array<{ id: string; name: string }> }).notebooks;
  const notebook = notebooks[0];
  expect(notebook).toBeTruthy();

  const title = `disabled-public-share-${Date.now()}`;
  const createResponse = await request.post("/api/v1/memos", {
    data: { notebookId: notebook.id, title, contentMarkdown: "Public sharing must remain disabled." },
  });
  expect(createResponse.status(), await createResponse.text()).toBe(201);
  const memoId = (await createResponse.json() as { memo: { id: string } }).memo.id;
  const publicShareRequests: string[] = [];

  try {
    await page.route("**/api/v1/auth/session", (route) => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...session,
        publicSharingEnabled: false,
        publicShareOrigin: "https://public.example.com",
        cloud: { ...(session.cloud as object | undefined), isTrial: true, billingUrl: "/settings?tab=billing" },
      }),
    }));
    page.on("request", (request) => {
      if (/\/api\/v1\/(memos|notebooks)\/[^/]+\/share(?:\?|$)/.test(request.url())) {
        publicShareRequests.push(request.url());
      }
    });

    await page.goto("/");
    await page.getByRole("button", { name: new RegExp(notebook.name) }).click();
    await page.locator(`[data-memo-id="${memoId}"]`).locator("button").first().click();
    await expect(page.locator(".ProseMirror")).toContainText("Public sharing must remain disabled.");
    await page.getByRole("button", { name: "分享笔记", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "分享笔记", exact: true });
    await expect(dialog.getByText("试用期暂不支持公开分享，升级至付费方案后即可使用。", { exact: true })).toBeVisible();
    const upgrade = dialog.getByRole("link", { name: "升级方案", exact: true });
    await expect(upgrade).toHaveAttribute("href", "/settings?tab=billing");
    await expect(dialog.getByRole("button", { name: "创建单篇分享链接", exact: true })).toHaveCount(0);
    expect(publicShareRequests).toEqual([]);
  } finally {
    await request.delete(`/api/v1/memos/${memoId}`);
  }
});
