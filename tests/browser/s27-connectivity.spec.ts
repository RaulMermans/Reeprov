import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { CONNECT_METHODS, methodSelectableForOnboarding } from "../../lib/studio/connectMethods";

async function configure(page: Page, name: string, method: string) {
  await page.goto("/dashboard/connect");
  await page.getByPlaceholder("e.g. Customer Support Agent").fill(name);
  await page.getByRole("group", { name: "Connection method" }).getByRole("button", { name: method }).click();
  await page.getByRole("button", { name: /Create project and continue/ }).click();
  await expect(page.getByText("Ingestion endpoint")).toBeVisible();
}

test("offers the verified methods only, each with its scope and install command", async ({ page }) => {
  await page.goto("/dashboard/connect");
  const offered = CONNECT_METHODS.filter(methodSelectableForOnboarding);
  await expect(page.getByRole("group", { name: "Connection method" }).getByRole("button")).toHaveCount(offered.length);
  for (const method of offered) {
    await configure(page, `Offer ${method.id}`, method.displayName);
    await expect(page.getByTestId("connect-method-scope")).toHaveText(method.summary);
    await page.getByRole("button", { name: "Instrumentation" }).click();
    if (method.install.startsWith("npm") || method.install.startsWith("pip")) {
      await expect(page.locator("pre").filter({ hasText: method.install })).toBeVisible();
    }
  }
});

test("the script shown for REST, pasted into a shell, is detected as the first execution", async ({ page }) => {
  await configure(page, "Paste the snippet", "HTTP / REST ingestion");
  await page.getByRole("button", { name: "Instrumentation" }).click();
  const script = await page.locator("pre").filter({ hasText: "/api/runs/start" }).innerText();
  await page.getByRole("button", { name: "Capture first execution" }).click();
  const cwd = await mkdtemp(join(tmpdir(), "reeprov-paste-"));
  try {
    await promisify(execFile)("bash", ["-eo", "pipefail", "-c", script], { cwd });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
  await expect(page.getByTestId("first-run-id")).toBeVisible({ timeout: 20_000 });
});

test("a project is deleted only after its id was typed and confirmed", async ({ page, request, baseURL }) => {
  for (const id of ["delete-me", "keep-me"]) {
    expect((await request.post("/api/projects", { data: { id, name: id }, headers: { origin: baseURL! } })).ok()).toBe(true);
  }
  const exists = async (id: string) => (await request.get(`/api/projects/${id}`)).status() === 200;
  await page.goto("/dashboard/projects");
  const openDialog = () => page.locator("div", { has: page.getByRole("button", { name: "Delete", exact: true }) })
    .filter({ hasText: "delete-me" }).last().getByRole("button", { name: "Delete", exact: true }).click();

  await openDialog();
  const confirm = page.getByRole("button", { name: "Confirm Delete" });
  await expect(confirm).toBeDisabled();
  await page.getByPlaceholder("delete-me").fill("keep-me");
  await expect(confirm).toBeDisabled();
  await page.getByPlaceholder("delete-me").fill("delete-me");
  await expect(confirm).toBeEnabled();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(await exists("delete-me")).toBe(true);

  await openDialog();
  await page.getByPlaceholder("delete-me").fill("delete-me");
  await confirm.click();
  await expect(confirm).toHaveCount(0);
  expect(await exists("delete-me")).toBe(false);
  expect(await exists("keep-me")).toBe(true);
});
