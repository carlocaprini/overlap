import {
  test,
  expect,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import { defaultLink, emptyConfig } from "../../src/domain/config";
import AxeBuilder from "@axe-core/playwright";
test("weekly overview keeps link layers separate and explicitly converts inheritance", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.schedule.weekly = [[[540, 1020]], [], [], [], [], [], []];
  const intro = defaultLink(),
    consultation = defaultLink(),
    inherited = defaultLink();
  intro.enabled = consultation.enabled = inherited.enabled = true;
  intro.text.en.title = "Intro";
  consultation.text.en.title = "Consultation";
  inherited.text.en.title = "Inherited";
  intro.schedule.weekly = [[[540, 720]], [], [], [], [], [], []];
  consultation.schedule.weekly = [[[660, 1140]], [], [], [], [], [], []];
  const links = [intro, consultation, inherited].map((config, index) => ({
    id: `00000000-0000-4000-8000-00000000000${index + 1}`,
    key: `synthetic${index}`,
    config,
  }));
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({
      json: {
        host,
        links,
        health: [],
        csrf: "test",
        revision: 1,
        usage: { day: null, week: null },
        agenda: {
          asOf: 1,
          until: 2,
          today: [],
          next: null,
          review: 0,
          firstReview: null,
        },
        upcoming: [],
        recoveryCount: 0,
        recovery: [],
      },
    }),
  );
  await page.goto("/admin");
  await page.getByRole("button", { name: "Availability", exact: true }).click();
  await page.getByRole("button", { name: "Weekly overview" }).last().click();
  await expect(
    page.getByRole("heading", { name: "Weekly overview" }),
  ).toBeVisible();
  await expect(page.getByText(/calendar conflicts/)).toBeVisible();
  await expect(
    page.getByLabel("Inherited (enabled, inherited)"),
  ).not.toBeChecked();
  await expect(
    page.getByRole("button", { name: /Intro 09:00–12:00/ }).first(),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /Intro 09:00–12:00/ })
    .first()
    .focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Start time")).toHaveValue("09:00");
  const consultationWindow = page.locator(".weekly-window").filter({
    has: page.getByRole("button", {
      name: /Consultation 11:00–19:00, Monday/,
    }),
  });
  await expect(consultationWindow.locator(".weekly-outside")).toHaveCount(1);
  await page
    .getByLabel("Select layer")
    .selectOption({ label: "Inherited (inherited)" });
  await page.getByRole("button", { name: "Add interval" }).click();
  const dialog = page.getByRole("dialog", { name: "Convert inherited hours" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByLabel("Inherited (enabled, inherited)"),
  ).not.toBeChecked();
  await page.getByRole("button", { name: "Add interval" }).click();
  await dialog.getByRole("button", { name: "Copy host hours" }).click();
  await expect(
    page.getByLabel("Inherited (enabled, custom hours)"),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", 320);
  const accessibility = await new AxeBuilder({ page })
    .include(".weekly-overview")
    .analyze();
  expect(accessibility.violations).toEqual([]);
});
test("weekly inheritance conversion saves independent copied and empty schedules", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.schedule.weekly = [[[540, 1020]], [[600, 720]], [], [], [], [], []];
  const links = ["Copied", "Empty", "Cancelled"].map((title, index) => {
    const config = defaultLink();
    config.enabled = true;
    config.text.en.title = title;
    return { id: `link-${index}`, key: `synthetic${index}`, config };
  });
  const state = {
    host,
    links,
    health: [],
    csrf: "test",
    revision: 1,
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
  };
  let saved:
    | {
        revision: number;
        host: typeof host.schedule.weekly;
        links: { id: string; weekly: typeof host.schedule.weekly | null }[];
      }
    | undefined;
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/v1/admin/weekly", async (route) => {
    saved = route.request().postDataJSON();
    state.host.schedule.weekly = saved!.host;
    for (const link of saved!.links) {
      state.links.find((item) => item.id === link.id)!.config.schedule.weekly =
        link.weekly;
    }
    state.revision++;
    await route.fulfill({ json: { revision: state.revision, changed: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Availability", exact: true }).click();
  await page.getByRole("button", { name: "Weekly overview" }).last().click();
  const layer = page.getByLabel("Select layer");
  const dialog = page.getByRole("dialog", { name: "Convert inherited hours" });
  await layer.selectOption({ label: "Cancelled (inherited)" });
  await page.getByRole("button", { name: "Add interval" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel("Cancelled (enabled, inherited)")).toBeVisible();
  await layer.selectOption({ label: "Copied (inherited)" });
  await page.getByRole("button", { name: "Add interval" }).click();
  await dialog.getByRole("button", { name: "Copy host hours" }).click();
  await layer.selectOption({ label: "Empty (inherited)" });
  await page.getByRole("button", { name: "Add interval" }).click();
  await dialog.getByRole("button", { name: "Start empty" }).click();
  await expect(page.getByLabel("Empty (enabled, custom hours)")).toBeVisible();
  await layer.selectOption({ label: "Host" });
  await page
    .getByRole("button", { name: /Host 09:00–17:00, Monday/ })
    .first()
    .click();
  await page.getByLabel("Start time").fill("10:00");
  await page.getByRole("button", { name: "Update interval" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => state.revision).toBe(2);
  expect(saved?.revision).toBe(1);
  expect(saved?.host).toEqual([
    [[600, 1020]],
    [[600, 720]],
    [],
    [],
    [],
    [],
    [],
  ]);
  expect(saved?.links).toEqual([
    { id: "link-0", weekly: [[[540, 1020]], [[600, 720]], [], [], [], [], []] },
    { id: "link-1", weekly: [[], [], [], [], [], [], []] },
  ]);
  expect(state.links[2].config.schedule.weekly).toBeNull();
});

test("weekly draft saves once and retains edits on revision conflict", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.schedule.weekly = [[[550, 610]], [], [], [], [], [], []];
  const state = {
    host,
    links: [],
    health: [],
    csrf: "test",
    revision: 1,
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
  };
  let writes = 0;
  let conflict = false;
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/v1/admin/weekly", async (route) => {
    writes++;
    const body = route.request().postDataJSON();
    if (conflict)
      return route.fulfill({ status: 409, json: { error: "stale_revision" } });
    expect(body.revision).toBe(state.revision);
    state.host.schedule.weekly = body.host;
    state.revision++;
    await route.fulfill({ json: { revision: state.revision, changed: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Availability", exact: true }).click();
  await page.getByRole("button", { name: "Weekly overview" }).last().click();
  await page.getByLabel("Weekday").selectOption({ label: "Tuesday" });
  await page.getByLabel("Start time").fill("11:00");
  await page.getByLabel("End time").fill("12:00");
  await expect(
    page.getByText(/Apply the interval editor changes before saving/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "Availability", exact: true }).click();
  await expect(page.getByLabel("Start time")).toHaveValue("11:00");
  await page.getByRole("button", { name: "Create interval" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => state.revision).toBe(2);
  expect(writes).toBe(1);
  expect(state.host.schedule.weekly[0]).toEqual([[550, 610]]);
  expect(state.host.schedule.weekly[1]).toEqual([[660, 720]]);
  const offGrid = page.locator(".weekly-window").filter({
    has: page.getByRole("button", { name: /Host 09:10–10:10, Monday/ }),
  });
  await offGrid.scrollIntoViewIfNeeded();
  const offGridBox = (await offGrid
    .locator(".weekly-window-button")
    .boundingBox())!;
  const fridayBox = (await page
    .locator(".weekly-timeline")
    .nth(4)
    .boundingBox())!;
  await page.mouse.move(
    offGridBox.x + offGridBox.width / 2,
    offGridBox.y + offGridBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    fridayBox.x + fridayBox.width / 2,
    offGridBox.y + offGridBox.height / 2,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect(
    page.getByRole("button", { name: /Host 09:15–10:15, Friday/ }).first(),
  ).toBeVisible();
  conflict = true;
  const timeline = page.locator(".weekly-timeline").nth(2);
  await timeline.scrollIntoViewIfNeeded();
  const box = (await timeline.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + (box.height * 11) / 24);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + (box.height * 12) / 24, {
    steps: 4,
  });
  await expect(page.locator(".weekly-preview")).toContainText("11:00–12:00");
  await page.mouse.up();
  const created = page.locator(".weekly-window").filter({
    has: page.getByRole("button", { name: /Host 11:00–12:00, Wednesday/ }),
  });
  const source = (await created
    .locator(".weekly-window-button")
    .boundingBox())!;
  const destination = (await page
    .locator(".weekly-timeline")
    .nth(3)
    .boundingBox())!;
  await page.mouse.move(
    source.x + source.width / 2,
    source.y + source.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    destination.x + destination.width / 2,
    source.y + source.height / 2,
    { steps: 4 },
  );
  await page.mouse.up();
  const moved = page.locator(".weekly-window").filter({
    has: page.getByRole("button", { name: /Host 11:00–12:00, Thursday/ }),
  });
  await expect(moved).toBeVisible();
  const firstHandle = (await moved
    .locator(".weekly-handle-start")
    .boundingBox())!;
  await page.mouse.move(
    firstHandle.x + firstHandle.width / 2,
    firstHandle.y + 3,
  );
  await page.mouse.down();
  await page.mouse.move(
    firstHandle.x + firstHandle.width / 2,
    firstHandle.y + 3 + 10,
    { steps: 3 },
  );
  await page.mouse.up();
  const resized = page.locator(".weekly-window").filter({
    has: page.getByRole("button", { name: /Host 11:15–12:00, Thursday/ }),
  });
  await expect(resized).toBeVisible();
  const lastHandle = (await resized
    .locator(".weekly-handle-end")
    .boundingBox())!;
  await page.mouse.move(
    lastHandle.x + lastHandle.width / 2,
    lastHandle.y + lastHandle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    lastHandle.x + lastHandle.width / 2,
    lastHandle.y + lastHandle.height / 2 + 10,
    { steps: 3 },
  );
  await page.mouse.up();
  await expect(
    page.getByRole("button", { name: /Host 11:15–12:15, Thursday/ }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/Configuration changed elsewhere/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Host 11:15–12:15, Thursday/ }).last(),
  ).toBeVisible();
  expect(state.host.schedule.weekly[2]).toEqual([]);
});

test("weekly overview can show and select an inherited layer among 128 links", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.schedule.weekly = [[[540, 1020]], [], [], [], [], [], []];
  const links = Array.from({ length: 128 }, (_, index) => {
    const config = defaultLink();
    config.enabled = true;
    config.text.en.title = "Same name";
    return {
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      key: `synthetic${index}`,
      config,
    };
  });
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({
      json: {
        host,
        links,
        health: [],
        csrf: "test",
        revision: 1,
        usage: { day: null, week: null },
        agenda: {
          asOf: 1,
          until: 2,
          today: [],
          next: null,
          review: 0,
          firstReview: null,
        },
        upcoming: [],
        recoveryCount: 0,
        recovery: [],
      },
    }),
  );
  await page.goto("/admin");
  await page.getByRole("button", { name: "Availability", exact: true }).click();
  await page.getByRole("button", { name: "Weekly overview" }).last().click();
  const layer = page.getByLabel("Same name (link 128) (enabled, inherited)");
  await expect(layer).not.toBeChecked();
  await layer.check();
  await expect(
    page
      .getByRole("button", { name: /Same name \(link 128\) 09:00–17:00/ })
      .first(),
  ).toBeVisible();
  await page
    .getByLabel("Select layer")
    .selectOption({ label: "Same name (link 128) (inherited)" });
  await page.getByRole("button", { name: "Add interval" }).click();
  await page
    .getByRole("dialog", { name: "Convert inherited hours" })
    .getByRole("button", { name: "Cancel" })
    .click();
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", 390);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", 768);
  await page
    .getByRole("combobox", { name: "Control Center section" })
    .selectOption("Availability");
  await expect(
    page.getByRole("button", { name: "Copy hours for Monday" }),
  ).toBeVisible();
});

for (const failure of ["verification", "replay"] as const) {
  test(`weekly ${failure} authorization failure keeps the original intent until reconciliation`, async ({
    page,
  }) => {
    const { host } = emptyConfig();
    const state = {
      host,
      links: [],
      health: [],
      csrf: "test",
      revision: 1,
      usage: { day: null, week: null },
      agenda: {
        asOf: 1,
        until: 2,
        today: [],
        next: null,
        review: 0,
        firstReview: null,
      },
      upcoming: [],
      recoveryCount: 0,
      recovery: [],
    };
    const attempts: unknown[] = [];
    const csrfHeaders: (string | undefined)[] = [];
    let denyState = false;
    await page.route("**/api/v1/login", (route) =>
      route.fulfill({ json: { csrf: "renewed" } }),
    );
    await page.route("**/api/v1/admin/state*", (route) =>
      denyState
        ? route.fulfill({ status: 401, json: { error: "unauthorized" } })
        : route.fulfill({ json: state }),
    );
    await page.route("**/api/v1/admin/weekly", async (route) => {
      const body = route.request().postDataJSON();
      attempts.push(body);
      csrfHeaders.push(route.request().headers()["x-csrf"]);
      if (attempts.length === 1) {
        state.host.schedule.weekly = body.host;
        state.revision = 2;
        if (failure === "verification") {
          denyState = true;
          return route.fulfill({ json: { revision: 2, changed: true } });
        }
        return route.abort("failed");
      }
      if (failure === "replay" && attempts.length === 2)
        return route.fulfill({ status: 401, json: { error: "unauthorized" } });
      return route.fulfill({ json: { revision: 2, changed: true } });
    });
    await page.goto("/admin");
    await page.getByRole("button", { name: "Weekly overview" }).click();
    await page.getByLabel("Start time").fill("09:10");
    await page.getByLabel("End time").fill("10:10");
    await page.getByRole("button", { name: "Create interval" }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    if (failure === "replay") {
      await expect(
        page.getByText(/uncertain|unverified/i).first(),
      ).toBeVisible();
      await page.getByRole("button", { name: "Retry same request" }).click();
    }
    await expect(
      page.getByText("Sign in again to reconcile this request."),
    ).toBeVisible();
    await expect(page.getByText(/weekly changes were not saved/i)).toHaveCount(
      0,
    );
    await expect(
      page.getByRole("button", { name: /Host 09:10–10:10/ }).first(),
    ).toBeVisible();
    denyState = false;
    await page.getByLabel("Owner password").fill("synthetic-password");
    await page.getByRole("button", { name: "Sign in again" }).click();
    await expect(
      page.getByText("Signed in. Retry the same request to reconcile."),
    ).toBeVisible();
    await page.getByRole("button", { name: "Retry same request" }).click();
    await expect(
      page.getByText("Weekly changes saved and verified."),
    ).toBeVisible();
    expect(
      attempts.every(
        (attempt) => JSON.stringify(attempt) === JSON.stringify(attempts[0]),
      ),
    ).toBe(true);
    expect(csrfHeaders.at(-1)).toBe("renewed");
  });
}

test("weekly interval deletion announces the affected draft window", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.schedule.weekly = [[[550, 610]], [], [], [], [], [], []];
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({
      json: {
        host,
        links: [],
        health: [],
        csrf: "test",
        revision: 1,
        usage: { day: null, week: null },
        agenda: {
          asOf: 1,
          until: 2,
          today: [],
          next: null,
          review: 0,
          firstReview: null,
        },
        upcoming: [],
        recoveryCount: 0,
        recovery: [],
      },
    }),
  );
  await page.goto("/admin");
  await page.getByRole("button", { name: "Weekly overview" }).click();
  await page
    .getByRole("button", { name: /Host 09:10–10:10, Monday/ })
    .first()
    .click();
  await expect(page.getByLabel("Start time")).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "Delete interval" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Start time")).toBeFocused();
  await expect(page.locator(".weekly-overview [role=status]")).toHaveText(
    "Host Monday 09:10–10:10 deleted from the draft. Save changes to apply it.",
  );
  await expect(page.getByText(/Unsaved changes: Host/)).toBeVisible();
});

test("weekly lost response replays the same request without claiming overwritten hours", async ({
  page,
}) => {
  const { host } = emptyConfig();
  const state = {
    host,
    links: [],
    health: [],
    csrf: "test",
    revision: 1,
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
  };
  const attempts: unknown[] = [];
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/v1/admin/weekly", async (route) => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (attempts.length === 1) {
      state.host.schedule.weekly = body.host;
      state.revision = 2;
      state.host.schedule.weekly = [[[780, 840]], [], [], [], [], [], []];
      state.revision = 3;
      return route.abort("failed");
    }
    await route.fulfill({ json: { revision: 2, changed: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Availability", exact: true }).click();
  await page.getByRole("button", { name: "Weekly overview" }).last().click();
  await page.getByLabel("Start time").fill("09:10");
  await page.getByLabel("End time").fill("10:10");
  await page.getByRole("button", { name: "Create interval" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/result is uncertain/)).toBeVisible();
  await page.getByRole("button", { name: "Retry same request" }).click();
  await expect(
    page.getByText(/save was acknowledged, but current hours differ/),
  ).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toEqual(attempts[0]);
  await expect(
    page.getByRole("button", { name: /Host 09:10–10:10/ }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toHaveCount(0);
});

test("weekly request lost before write retries without creating a second intent", async ({
  page,
}) => {
  const { host } = emptyConfig();
  const state = {
    host,
    links: [],
    health: [],
    csrf: "test",
    revision: 1,
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
  };
  const attempts: unknown[] = [];
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/v1/admin/weekly", async (route) => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (attempts.length === 1) return route.abort("failed");
    state.host.schedule.weekly = body.host;
    state.revision = 2;
    return route.fulfill({ json: { revision: 2, changed: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Weekly overview" }).click();
  await page.getByLabel("Start time").fill("09:10");
  await page.getByLabel("End time").fill("10:10");
  await page.getByRole("button", { name: "Create interval" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/result is uncertain/)).toBeVisible();
  expect(state.revision).toBe(1);
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Retry same request" }).click();
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toBeVisible();
  expect(attempts[1]).toEqual(attempts[0]);
});

test("weekly lost request reconciles a later revision before a fresh save", async ({
  page,
}) => {
  const { host } = emptyConfig();
  const state = {
    host,
    links: [],
    health: [],
    csrf: "test",
    revision: 1,
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
  };
  const attempts: {
    revision: number;
    request: string;
    host: typeof host.schedule.weekly;
  }[] = [];
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/v1/admin/weekly", async (route) => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (attempts.length === 1) {
      state.host.schedule.weekly = [[[780, 840]], [], [], [], [], [], []];
      state.revision = 2;
      return route.abort("failed");
    }
    if (attempts.length === 2)
      return route.fulfill({ status: 409, json: { error: "stale_revision" } });
    state.host.schedule.weekly = body.host;
    state.revision = 3;
    return route.fulfill({ json: { revision: 3, changed: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Weekly overview" }).click();
  await page.getByLabel("Start time").fill("09:10");
  await page.getByLabel("End time").fill("10:10");
  await page.getByRole("button", { name: "Create interval" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/result is uncertain/)).toBeVisible();
  await page.getByRole("button", { name: "Retry same request" }).click();
  await expect(page.getByText(/Configuration changed elsewhere/)).toBeVisible();
  expect(attempts[1]).toEqual(attempts[0]);
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: /Reapply my changed schedules/ })
    .click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toBeVisible();
  expect(attempts[2].revision).toBe(2);
  expect(attempts[2].request).not.toBe(attempts[0].request);
});

test("an unresolved weekly request can be compared before an explicit new save", async ({
  page,
}) => {
  const { host } = emptyConfig();
  const state = {
    host,
    links: [],
    health: [],
    csrf: "test",
    revision: 1,
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
  };
  const attempts: {
    revision: number;
    request: string;
    host: typeof host.schedule.weekly;
  }[] = [];
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/v1/admin/weekly", async (route) => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (attempts.length === 1) return route.abort("failed");
    if (attempts.length === 2)
      return route.fulfill({
        status: 409,
        json: { error: "request_conflict" },
      });
    state.host.schedule.weekly = body.host;
    state.revision = 2;
    return route.fulfill({ json: { revision: 2, changed: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Weekly overview" }).click();
  await page.getByLabel("Start time").fill("09:10");
  await page.getByLabel("End time").fill("10:10");
  await page.getByRole("button", { name: "Create interval" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("button", { name: "Retry same request" }).click();
  await expect(page.getByText(/result is uncertain/)).toBeVisible();
  await page.getByRole("button", { name: "Compare current revision" }).click();
  await expect(
    page.getByText(/matching values alone do not prove/),
  ).toBeVisible();
  page.once("dialog", (dialog) => void dialog.accept());
  await page
    .getByRole("button", { name: /Reapply my changed schedules/ })
    .click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toBeVisible();
  expect(attempts[1]).toEqual(attempts[0]);
  expect(attempts[2].request).not.toBe(attempts[0].request);
});

test("weekly editor preserves Sunday overnight hours and rejects a ninth interval", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.schedule.weekly = [
    Array.from({ length: 8 }, (_, i): [number, number] => [
      i * 60,
      i * 60 + 30,
    ]),
    [],
    [],
    [],
    [],
    [],
    [[1390, 80]],
  ];
  const state = {
    host,
    links: [],
    health: [],
    csrf: "test",
    revision: 1,
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
  };
  let writes = 0;
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/v1/admin/weekly", async (route) => {
    writes++;
    const body = route.request().postDataJSON();
    state.host.schedule.weekly = body.host;
    state.revision++;
    await route.fulfill({ json: { revision: state.revision, changed: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Weekly overview" }).click();
  await expect(
    page.getByRole("button", { name: /Host 23:10–24:00, Sunday/ }).first(),
  ).toBeVisible();
  await expect(
    page
      .getByRole("button", {
        name: /Host 00:00–01:20, Monday.*continues from Sunday/,
      })
      .first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create interval" }).click();
  await expect(
    page.getByText("Each day can have at most eight intervals."),
  ).toBeVisible();
  expect(writes).toBe(0);
  await page.getByLabel("Weekday").selectOption({ label: "Tuesday" });
  await page.getByRole("button", { name: "Create interval" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toBeVisible();
  expect(state.host.schedule.weekly[6]).toEqual([[1390, 80]]);
  expect(state.host.schedule.weekly[0]).toHaveLength(8);
  expect(writes).toBe(1);
});

test("weekly save requires a valid receipt even when current hours match", async ({
  page,
}) => {
  const { host } = emptyConfig();
  const state = {
    host,
    links: [],
    health: [],
    csrf: "test",
    revision: 1,
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
  };
  const attempts: unknown[] = [];
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route("**/api/v1/admin/weekly", async (route) => {
    const body = route.request().postDataJSON();
    attempts.push(body);
    if (attempts.length === 1) {
      state.host.schedule.weekly = body.host;
      state.revision = 2;
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ json: { revision: 2, changed: true } });
  });
  await page.goto("/admin");
  await page.getByRole("button", { name: "Weekly overview" }).click();
  await page.getByLabel("Start time").fill("09:10");
  await page.getByLabel("End time").fill("10:10");
  await page.getByRole("button", { name: "Create interval" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText(/result is uncertain/)).toBeVisible();
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Retry same request" }).click();
  await expect(
    page.getByText("Weekly changes saved and verified."),
  ).toBeVisible();
  expect(attempts[1]).toEqual(attempts[0]);
});

async function controlContrast(control: Locator, outline = false) {
  return control.evaluate((el, outline) => {
    const luminance = (rgb: string) => {
      const [r, g, b] = rgb
        .match(/\d+/g)!
        .slice(0, 3)
        .map((v) => Number(v) / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const css = getComputedStyle(el),
      a = luminance(
        outline
          ? getComputedStyle(el.closest(".invite-panel")!).backgroundColor
          : css.backgroundColor,
      ),
      b = luminance(outline ? css.outlineColor : css.borderTopColor);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, outline);
}
for (const config of [
  { width: 1280, lang: "en", mode: "light" },
  { width: 390, lang: "it", mode: "dark" },
  { width: 768, lang: "it", mode: "light" },
  { width: 320, lang: "en", mode: "dark" },
] as const) {
  test(
    "guest layout " + config.width + " " + config.lang + " " + config.mode,
    async ({ page }) => {
      await page.setViewportSize({ width: config.width, height: 840 });
      await page.emulateMedia({
        colorScheme: config.mode,
        reducedMotion: "reduce",
      });
      await page.clock.setFixedTime(new Date("2027-02-02T08:00:00Z"));
      await page.goto("/demo/?lang=" + config.lang);
      await expect(
        page.getByRole("button", {
          name: config.lang === "it" ? /Scegli il primo/ : /Pick earliest/,
        }),
      ).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      if (config.width < 400)
        await expect(
          page.getByRole("button", { name: /Pick earliest|Scegli il primo/ }),
        ).toBeInViewport({ ratio: 1 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(
        (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
      ).toEqual([]);
      await expect(page).toHaveScreenshot(
        "guest-" +
          config.width +
          "-" +
          config.lang +
          "-" +
          config.mode +
          ".png",
      );
    },
  );
}
test("owner sign-in supports narrow view, keyboard and zoom", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/admin");
  expect(
    await controlContrast(page.getByLabel("Owner password")),
  ).toBeGreaterThanOrEqual(3);
  await page.getByLabel("Owner password").focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Sign in" })).toBeFocused();
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
  ).toEqual([]);
  await page.route("**/api/v1/login", (route) =>
    route.fulfill({ status: 401, json: { error: "unauthorized" } }),
  );
  await page.getByLabel("Owner password").fill("invalid");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("status")).toHaveAttribute("data-tone", "error");
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
for (const [state, phase, conference] of [
  ["pending", "intent", "pending"],
  ["confirmed", "done", "failed"],
  ["confirmed", "done", "pending"],
  ["confirmed", "done", "ready"],
  ["cancelled", "done", "not_applicable"],
]) {
  test("persisted status " + state + " / " + conference, async ({ page }) => {
    const colorScheme =
      conference === "ready" || state === "pending" ? "dark" : "light";
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 820, height: 920 });
    await page.route("**/api/v1/status", (route) =>
      route.fulfill({
        json: {
          id: "example",
          link: "example",
          version: 2,
          state,
          start: Date.UTC(2027, 1, 2, 14),
          duration: 30,
          meet:
            conference === "ready"
              ? "https://meet.google.com/aaa-bbbb-ccc"
              : "",
          conference,
          csrf: "",
          revision: 1,
          operation: { kind: "create", phase },
          presentation: { name: "Studio Loop", title: "Consultation" },
        },
      }),
    );
    await page.goto("/status?lang=it");
    await expect(
      page.getByRole("heading", {
        name:
          state === "pending"
            ? "Verifica in corso"
            : state === "confirmed"
              ? "Prenotazione confermata"
              : "Prenotazione annullata",
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Consultation", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".receipt-heading")).toHaveAttribute(
      "data-state",
      state,
    );
    await expect(page.locator(".confirmed-mark")).toHaveCount(
      state === "confirmed" ? 1 : 0,
    );
    expect(await page.locator(".converge").count()).toBe(0);
    if (conference === "failed")
      await expect(
        page.getByText("L’organizzatore deve verificare Meet."),
      ).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(
      (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
    ).toEqual([]);
    await expect(page.locator("main")).toHaveScreenshot(
      "receipt-" + state + "-" + conference + "-" + colorScheme + ".png",
    );
  });
}
test("phone invitation keeps a long welcome accessible and renews a consumed challenge", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 });
  const time = Date.now() + 86400000,
    tokens: string[] = [];
  let drafts = 0,
    staleSession = false;
  let scriptLoads = 0,
    finishFirst!: () => void;
  const first = new Promise<void>((r) => (finishFirst = r));
  await page.route("https://challenges.cloudflare.com/**", async (r) => {
    const n = ++scriptLoads;
    if (n === 1) {
      await first;
      return r.abort("failed");
    }
    if (n === 2) return r.abort("failed");
    return r.fulfill({
      contentType: "application/javascript",
      body:
        'let count=0;window.turnstile={render(el,opt){el.dataset.widgetLanguage=opt.language;opt.callback("proof"+' +
        n +
        '+"-"+(++count));return String(count)},remove(){}}',
    });
  });
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        lang: "en",
        host: "Studio Loop",
        title:
          "A long invitation for a conversation about the next design research and planning session",
        welcome: "Welcome to our scheduling page. ".repeat(24),
        duration: 30,
        note: true,
        theme: "indigo",
        siteKey: "sample",
        paused: false,
        revision: 1,
        horizon: 14,
      },
    }),
  );
  await page.route("**/api/v1/invites/example/slots?*", (r) =>
    r.fulfill({ json: { slots: [time], revision: 1 } }),
  );
  await page.route("**/api/v1/draft", (r) => {
    drafts++;
    staleSession = false;
    return r.fulfill({ json: { csrf: "test" } });
  });
  await page.route("**/api/v1/invites/example/book", (r) => {
    const token = r.request().postDataJSON().challenge;
    expect(tokens).not.toContain(token);
    tokens.push(token);
    return tokens.length === 1
      ? r.fulfill({ status: 503, json: { error: "booking_unavailable" } })
      : tokens.length === 2
        ? r.fulfill({ status: 403, json: { error: "challenge_failed" } })
        : r.fulfill({ json: { phase: "done" } });
  });
  await page.route("**/api/v1/status?*", (r) =>
    staleSession
      ? r.fulfill({ status: 401, json: { error: "unauthorized" } })
      : r.fulfill({
          json: {
            state: "confirmed",
            link: "example",
            id: "booking",
            start: time,
            version: 1,
            duration: 30,
            csrf: "test",
            revision: 1,
            operation: { kind: "create", phase: "done" },
          },
        }),
  );
  await page.goto("/b/example?lang=en");
  const earliest = page.getByRole("button", { name: /Pick earliest/ });
  await expect(earliest).toBeInViewport({ ratio: 1 });
  await page.getByText("Invitation details", { exact: true }).click();
  await expect(page.locator("details p")).toBeVisible();
  await page.getByText("Invitation details", { exact: true }).click();
  await earliest.click();
  await expect.poll(() => scriptLoads).toBe(1);
  await page.getByRole("button", { name: /Change time/ }).click();
  finishFirst();
  await earliest.click();

  expect(
    await controlContrast(page.locator("textarea")),
  ).toBeGreaterThanOrEqual(3);
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  const confirm = page.getByRole("button", { name: "Confirm booking" });
  await expect(confirm).toBeDisabled();
  await page.getByRole("button", { name: "Retry verification" }).click();
  await expect(page.locator("[data-widget-language]")).toHaveAttribute(
    "data-widget-language",
    "en",
  );
  await page.getByRole("combobox", { name: "Language" }).selectOption("it");
  await expect(page.locator("[data-widget-language]")).toHaveAttribute(
    "data-widget-language",
    "it",
  );
  await expect(page.getByRole("link", { name: "Con Overlap" })).toBeVisible();
  await page.getByRole("combobox", { name: "Lingua" }).selectOption("en");
  await expect(page.locator("[data-widget-language]")).toHaveAttribute(
    "data-widget-language",
    "en",
  );
  await confirm.click();
  await expect(page.getByText(/cannot verify availability/)).toBeVisible();
  await confirm.click();
  await expect(page.getByText(/Complete the verification/)).toBeVisible();
  staleSession = true;
  await page.reload();
  await earliest.click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  await confirm.click();
  await expect(
    page.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  expect(new Set(tokens).size).toBe(3);
  expect(drafts).toBeGreaterThanOrEqual(2);
});
for (const scope of ["manage", "status"]) {
  test(
    scope + " shows private receipt loading and recovers after retry",
    async ({ page }) => {
      let release!: () => void;
      const waiting = new Promise<void>((r) => {
        release = r;
      });
      let calls = 0;
      await page.route(
        "**/api/v1/" + (scope === "manage" ? "manage/status" : "status"),
        async (r) => {
          if (!calls++) {
            await waiting;
            return r.fulfill({ status: 503, json: { error: "unavailable" } });
          }
          return r.fulfill({
            json: {
              id: "test",
              link: "example",
              state: "cancelled",
              start: Date.now(),
              version: 2,
              duration: 30,
              csrf: "test",
              revision: 1,
              operation: { kind: "cancel", phase: "done" },
            },
          });
        },
      );
      await page.goto("/" + scope + "?lang=en");
      await expect(page.getByText("Checking your booking…")).toBeVisible();
      await expect(page.getByText("Find a time")).toHaveCount(0);
      release();
      await page.getByRole("button", { name: "Retry" }).click();
      await expect(page.getByText("Booking cancelled")).toBeVisible();
      await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
    },
  );
}

test("an interrupted confirmation recovers its original receipt before offering more slots", async ({
  page,
}) => {
  const time = Date.now() + 86400000;
  let request = "",
    books = 0,
    statusAvailable = false;
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        title: "Consultation",
        host: "Studio Loop",
        lang: "en",
        duration: 30,
        horizon: 21,
        revision: 1,
      },
    }),
  );
  await page.route("**/api/v1/invites/example/slots?*", (r) =>
    r.fulfill({ json: { slots: [time], revision: 1 } }),
  );
  await page.route("**/api/v1/draft", (r) =>
    r.fulfill({ json: { csrf: "test" } }),
  );
  await page.route("**/api/v1/invites/example/book", (r) => {
    request = r.request().postDataJSON().request;
    books++;
    return r.abort("connectionreset");
  });
  await page.route("**/api/v1/status?*", (r) => {
    expect(new URL(r.request().url()).searchParams.get("attempt")).toBe(
      request,
    );
    if (!statusAvailable)
      return r.fulfill({ status: 503, json: { error: "unavailable" } });
    return r.fulfill({
      json: {
        state: "confirmed",
        link: "example",
        id: "original",
        start: time,
        version: 1,
        duration: 30,
        csrf: "test",
        revision: 1,
        operation: { kind: "create", phase: "done" },
      },
    });
  });
  await page.goto("/b/example?lang=en");
  await page.getByRole("button", { name: /Pick earliest/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  await page.getByRole("button", { name: "Confirm booking" }).click();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  await page.reload();
  await expect(retry).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Pick earliest|Confirm booking/ }),
  ).toHaveCount(0);
  statusAvailable = true;
  await retry.click();
  await expect(
    page.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.get("attempt")).toBe(request);
  expect(books).toBe(1);
});

test("invitation metadata and earliest search remain distinct from empty weeks and manual browsing", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2027-02-02T08:00:00Z"));
  let release!: () => void;
  const waiting = new Promise<void>((r) => {
      release = r;
    }),
    days: string[] = [];
  await page.route("**/api/v1/invites/example?*", async (r) => {
    await waiting;
    await r.fulfill({
      json: {
        id: "example",
        title: "Consultation",
        host: "Studio Loop",
        duration: 30,
        horizon: 30,
        revision: 1,
      },
    });
  });
  await page.route("**/api/v1/invites/example/slots?*", (r) => {
    const d = new URL(r.request().url()).searchParams.get("date")!;
    days.push(d);
    return r.fulfill({
      json: {
        slots: d === "2027-02-16" ? [Date.parse("2027-02-17T10:00:00Z")] : [],
        revision: 1,
      },
    });
  });
  await page.goto("/b/example?lang=en");
  await expect(page.getByText("Loading your invitation…")).toBeVisible();
  await expect(page.getByText(/No times available/)).toHaveCount(0);
  release();
  const earliest = page.getByRole("button", { name: /Pick earliest/ });
  await expect(earliest).toBeVisible();
  expect(days).toEqual(["2027-02-02", "2027-02-09", "2027-02-16"]);
  await expect(page.getByLabel("Starting date")).toHaveValue("2027-02-16");
  const zone = page.getByLabel("Time zone");
  await zone.fill("Invalid/Zone");
  await zone.press("Tab");
  await expect(zone).toHaveValue("Invalid/Zone");
  await expect(page.getByRole("alert")).toContainText(
    "Times are still shown in UTC",
  );
  await zone.fill("UTC");
  await page.getByRole("button", { name: "Afternoon", exact: true }).click();
  await expect(page.getByText(/Select All to see other times/)).toBeVisible();
  await expect(earliest).toHaveCount(0);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await earliest.click();
  await zone.fill("Invalid/Zone");
  await zone.press("Tab");
  await expect(zone).toHaveValue("Invalid/Zone");
  await expect(page.getByRole("alert")).toContainText(
    "Times are still shown in UTC",
  );
  await zone.fill("UTC");
  await page.getByRole("button", { name: /Change time/ }).click();
  const earlier = page.getByRole("button", { name: /Earlier/ });
  await earlier.focus();
  await earlier.press("Enter");
  await expect(page.getByText(/Try later dates/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Later/ })).toBeEnabled();
  await expect(earlier).toBeFocused();
  expect(days.at(-1)).toBe("2027-02-09");
});

test.describe("guest-local dates and language preference", () => {
  test.use({ timezoneId: "Europe/Rome", locale: "it-IT" });
  test("explicit English persists into the demo and after reload", async ({
    page,
  }) => {
    await page.goto("/it/");
    await page.getByLabel("Lingua").selectOption("en");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await page
      .locator(".home-hero")
      .getByRole("link", { name: /Try the demo/ })
      .click();
    await expect(
      page.getByRole("button", { name: /Pick earliest time/ }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
  test("final partial week and changed invitation terms stay selectable at their common revision", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date("2027-01-01T12:00Z"));
    let revision = 1;
    const until = Date.parse("2027-01-08T08:00Z");
    await page.route("**/api/v1/invites/example?*", (r) =>
      r.fulfill({
        json: {
          id: "example",
          title: "Meeting",
          host: "Studio Loop",
          revision,
          duration: revision === 1 ? 30 : 60,
          horizon: 7,
        },
      }),
    );
    await page.route("**/api/v1/invites/example/slots?*", (r) => {
      const first =
        new URL(r.request().url()).searchParams.get("date") === "2027-01-01";
      revision = first ? 1 : 2;
      return r.fulfill({
        json: {
          slots: [
            Date.parse(first ? "2027-01-02T18:00Z" : "2027-01-08T04:00Z"),
          ],
          revision,
          until,
        },
      });
    });
    await page.goto("/b/example?lang=en");
    await expect(
      page.getByRole("button", { name: /Pick earliest/ }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Later/ }).click();
    await expect(page.getByLabel("Starting date")).toHaveValue("2027-01-08");
    await expect(page.getByLabel("Starting date")).toHaveAttribute(
      "max",
      "2027-01-08",
    );
    await expect(page.getByRole("button", { name: /Later/ })).toBeDisabled();
    await page.getByRole("button", { name: /Pick earliest/ }).click();
    await expect(page.locator("main")).toContainText("60 min");
    await expect(
      page.getByRole("button", { name: "Confirm booking" }),
    ).toBeVisible();
  });
});
test("a dropped create with an absent receipt retries under its original UUID", async ({
  page,
}) => {
  await checkGuestRetry(page, (route) => route.abort("connectionreset"));
});

test("a booking write with a bodyless 404 reconciles and retries under its original UUID", async ({
  page,
}) => {
  await checkGuestRetry(page, (route) =>
    route.fulfill({ status: 404, body: "" }),
  );
});

async function checkGuestRetry(
  page: Page,
  failFirstBooking: (route: Route) => Promise<void>,
) {
  const time = Date.now() + 86400000,
    keys: string[] = [];
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        title: "Meeting",
        host: "Studio Loop",
        duration: 30,
        revision: 1,
        horizon: 7,
      },
    }),
  );
  await page.route("**/api/v1/invites/example/slots?*", (r) =>
    r.fulfill({ json: { slots: [time], revision: 1 } }),
  );
  await page.route("**/api/v1/draft", (r) =>
    r.fulfill({ json: { csrf: "test" } }),
  );
  await page.route("**/api/v1/invites/example/book", (r) => {
    keys.push(r.request().postDataJSON().request);
    return keys.length === 1
      ? failFirstBooking(r)
      : r.fulfill({ json: { phase: "done" } });
  });
  await page.route("**/api/v1/status?*", (r) =>
    keys.length === 1
      ? r.fulfill({ status: 404, json: { error: "status_unavailable" } })
      : r.fulfill({
          json: {
            id: "booking",
            link: "example",
            state: "confirmed",
            version: 1,
            duration: 30,
            start: time,
            csrf: "test",
            operation: { kind: "create", phase: "done" },
          },
        }),
  );
  await page.goto("/b/example?lang=en");
  await page.getByRole("button", { name: /Pick earliest/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  const confirm = page.getByRole("button", { name: "Confirm booking" });
  const reconciliation = page.waitForRequest(
    (req) => new URL(req.url()).pathname === "/api/v1/status",
  );
  await confirm.click();
  const statusRequest = await reconciliation;
  expect(keys).toHaveLength(1);
  expect(new URL(statusRequest.url()).searchParams.get("attempt")).toBe(
    keys[0],
  );
  await page.reload();
  await page.getByRole("button", { name: /Pick earliest/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  await confirm.click();
  await expect(
    page.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  expect(keys.length).toBe(2);
  expect(keys[0]).toBe(keys[1]);
}

for (const mode of ["loading", "empty", "error", "paused"] as const) {
  test("invitation state baseline " + mode, async ({ page }) => {
    const it = mode === "empty" || mode === "error",
      lang = it ? "it" : "en",
      colorScheme = it ? "dark" : "light";
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 700, height: 900 });
    await page.clock.setFixedTime(new Date("2027-01-05T12:00Z"));
    await page.route("**/api/v1/invites/example?*", (r) =>
      r.fulfill({
        json: {
          id: "example",
          host: "Studio Loop",
          title: "Consultation",
          duration: 30,
          revision: 1,
          horizon: 5,
        },
      }),
    );
    let finish!: () => void;
    const pending = new Promise<void>((r) => (finish = r));
    await page.route("**/api/v1/invites/example/slots?*", async (r) => {
      if (mode === "loading") await pending;
      if (mode === "error" || mode === "paused")
        return r.fulfill({
          status: mode === "paused" ? 409 : 503,
          json: { error: mode === "paused" ? "paused" : "unavailable" },
        });
      return r.fulfill({
        json: { slots: [], revision: 1, until: Date.UTC(2027, 0, 10) },
      });
    });
    try {
      await page.goto("/b/example?lang=" + lang);
      const message = {
        loading: "Checking calendars…",
        empty: /Chiedi a chi ti ha inviato l’invito/,
        error: /Al momento non possiamo verificare la disponibilità/,
        paused: /Booking is paused/,
      }[mode];
      await expect(page.getByText(message)).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      expect(
        (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
      ).toEqual([]);
      await expect(page.locator("main")).toHaveScreenshot(
        "invitation-" + mode + "-" + colorScheme + ".png",
      );
    } finally {
      finish();
    }
  });
}
test("owner health and booking status baselines", async ({ page }) => {
  let lastSuccess: number | null = null;
  const host = emptyConfig().host;
  host.profile.name = "Studio Loop";
  await page.setViewportSize({ width: 950, height: 900 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.route("**/api/v1/admin/state*", (r) =>
    r.fulfill({
      json: {
        host,
        links: [],
        health: [
          {
            provider: "google",
            health: "reauth_required",
            checked: Date.UTC(2027, 0, 5),
            lastSuccess,
            sources: [],
          },
        ],
        csrf: "test",
        usage: { day: null, week: null },
        agenda: {
          asOf: Date.UTC(2027, 0, 5, 12),
          until: Date.UTC(2027, 0, 6),
          today: [],
          next: null,
          review: 1,
          firstReview: "sample",
        },
        upcoming: [],
        recoveryCount: 1,
        recovery: [{ id: "sample", kind: "move", phase: "review", attempt: 1 }],
        revision: 1,
      },
    }),
  );
  await page.goto("/admin");
  await expect(
    page.getByRole("button", { name: "Reconnect Google Calendar" }),
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".admin-content")).toHaveScreenshot(
    process.platform === "darwin"
      ? "owner-overview-dark-macos.png"
      : "owner-overview-dark.png",
  );
  await page.getByRole("button", { name: "Calendars", exact: true }).click();
  await expect(page.getByText(/Reconnect this account/)).toBeVisible();
  await expect(page.locator(".admin-content")).toHaveScreenshot(
    process.platform === "darwin"
      ? "owner-health-dark-macos.png"
      : "owner-health-dark.png",
  );
  lastSuccess = Date.UTC(2027, 0, 4);
  await page.reload();
  await page.getByRole("button", { name: "Calendars", exact: true }).click();
  await expect(
    page.getByText(/1\/5\/2027.*Last success 1\/4\/2027/),
  ).toBeVisible();
});

test("disabling a previously completed note submits only fields in the current invitation", async ({
  page,
}) => {
  const time = Date.now() + 86400000;
  let revision = 1,
    writes = 0;
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        title: "Meeting",
        host: "Studio Loop",
        duration: 30,
        revision,
        note: revision === 1,
        horizon: 7,
      },
    }),
  );
  await page.route("**/api/v1/invites/example/slots?*", (r) =>
    r.fulfill({ json: { slots: [time], revision } }),
  );
  await page.route("**/api/v1/draft", (r) =>
    r.fulfill({ json: { csrf: "test" } }),
  );
  await page.route("**/api/v1/invites/example/book", (r) => {
    const { guest } = r.request().postDataJSON();
    if (revision === 1) {
      expect(guest.note).toBe("A draft note");
      revision = 2;
      return r.fulfill({ status: 409, json: { error: "stale_revision" } });
    }
    expect(guest.note).toBe("");
    writes++;
    return r.fulfill({ json: { phase: "done" } });
  });
  await page.route("**/api/v1/status?*", (r) =>
    r.fulfill({
      json: {
        id: "receipt",
        link: "example",
        state: "confirmed",
        start: time,
        version: 1,
        duration: 30,
        operation: { kind: "create", phase: "done" },
      },
    }),
  );
  await page.goto("/b/example?lang=en");
  const earliest = page.getByRole("button", { name: /Pick earliest/ });
  await earliest.click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  await page.locator("textarea").fill("A draft note");
  const confirm = page.getByRole("button", { name: "Confirm booking" });
  await confirm.click();
  await earliest.click();
  await expect(page.locator("textarea")).toHaveCount(0);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Synthetic Guest",
  );
  await confirm.click();
  await expect(
    page.getByRole("heading", { name: "Booking confirmed" }),
  ).toBeVisible();
  expect(writes).toBe(1);
});

test("a superseded conference read cannot reopen a cancelled booking", async ({
  page,
}) => {
  const original = {
    id: "synthetic",
    link: "example",
    version: 1,
    duration: 30,
    start: Date.now() + 86400000,
    revision: 1,
    csrf: "proof",
    state: "confirmed",
    conference: "pending",
    operation: { id: "initial", phase: "done", kind: "create" },
  };
  let announceStart!: () => void, releaseResponse!: () => void;
  const started = new Promise<void>((resolve) => (announceStart = resolve)),
    finish = new Promise<void>((resolve) => (releaseResponse = resolve));
  let reads = 0,
    cancelled = false;
  await page.route("**/api/v1/manage/status*", async (r) => {
    if (++reads === 2) {
      announceStart();
      await finish;
      return r.fulfill({ json: original });
    }
    return r.fulfill({
      json: cancelled
        ? { ...original, state: "cancelled", conference: "not_applicable" }
        : original,
    });
  });
  await page.route("**/api/v1/manage/mutate*", (r) => {
    cancelled = true;
    return r.fulfill({ json: { phase: "done", state: "cancelled" } });
  });
  await page.goto("/manage?booking=synthetic");
  await started;
  await page.getByRole("button", { name: "Cancel booking" }).click();
  await page.getByRole("button", { name: "Confirm cancellation" }).click();
  await expect(
    page.getByRole("heading", { name: "Booking cancelled" }),
  ).toBeVisible();
  const arrival = page.waitForResponse((r) =>
    r.url().includes("/manage/status"),
  );
  releaseResponse();
  await (await arrival).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(
    page.getByRole("heading", { name: "Booking cancelled" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Reschedule" })).toHaveCount(0);
});

test("an interrupted exchange never falls back to another managed appointment", async ({
  page,
}) => {
  const old = {
    id: "appointment-a",
    state: "confirmed",
    csrf: "a",
    presentation: { title: "Appointment A" },
    duration: 30,
    revision: 1,
    version: 1,
    start: Date.now() + 86400000,
  };
  const reads: string[] = [];
  await page.route("**/api/v1/manage/status*", (r) => {
    const id = new URL(r.request().url()).searchParams.get("booking");
    reads.push(id ?? "");
    return r.fulfill({
      json:
        id === "appointment-b"
          ? { ...old, id, csrf: "b", presentation: { title: "Appointment B" } }
          : old,
    });
  });
  let attempts = 0;
  await page.route("**/api/v1/manage/exchange", (r) =>
    ++attempts === 1
      ? r.abort("failed")
      : r.fulfill({ json: { booking: "appointment-b", csrf: "b" } }),
  );
  await page.goto("/manage?booking=appointment-a");
  await expect(
    page.getByRole("heading", { name: "Appointment A" }),
  ).toBeVisible();
  await page.goto("/manage#synthetic-second-link");
  await expect(
    page.getByRole("button", { name: "Retry", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe("");
  await page.reload();
  await expect(page.getByText(/Open the management link/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retry", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Cancel booking" }),
  ).toHaveCount(0);
  expect(reads).toEqual(["appointment-a"]);
  await page.goto("/manage#synthetic-second-link");
  await expect(
    page.getByRole("heading", { name: "Appointment B" }),
  ).toBeVisible();
  expect(reads).toEqual(["appointment-a", "appointment-b"]);
});

test("earliest search follows local midnight and both invitation texts remain available", async ({
  page,
}) => {
  const now = Date.UTC(2027, 0, 2, 0, 30),
    slot = now + 1800000;
  await page.clock.setFixedTime(new Date(now));
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        title: "Consultation",
        host: "Studio Loop",
        welcome: "Welcome to the studio",
        description: "Review the revised plan",
        note: false,
        duration: 30,
        revision: 1,
        horizon: 1,
        paused: false,
      },
    }),
  );
  const requests: string[] = [];
  await page.route("**/api/v1/invites/example/slots?*", (r) => {
    const query = new URL(r.request().url()).searchParams;
    const date = query.get("date"),
      zone = query.get("zone");
    requests.push(zone + ":" + date);
    return r.fulfill({
      json: {
        slots:
          zone === "America/Los_Angeles" && date !== "2027-01-01" ? [] : [slot],
        until: now + 86400000,
        revision: 1,
      },
    });
  });
  await page.goto("/b/example?lang=en");
  await expect(
    page
      .getByText("Review the revised plan", { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  await expect(
    page
      .getByText("Welcome to the studio", { exact: true })
      .filter({ visible: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Time zone", exact: true })
    .fill("America/Los_Angeles");
  await expect
    .poll(() => requests.at(-1))
    .toBe("America/Los_Angeles:2027-01-01");
  await page.getByRole("button", { name: /Pick earliest/ }).click();
  await expect(
    page.getByRole("heading", { name: "Your details" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 780 });
  await page.getByText("Invitation details", { exact: true }).click();
  await expect(
    page.locator("details").getByText("Review the revised plan"),
  ).toBeVisible();
  await expect(
    page.locator("details").getByText("Welcome to the studio"),
  ).toBeVisible();
});

test("host review with a ready conference allows a guest to refresh the same appointment", async ({
  page,
}) => {
  const receipt = {
    id: "original",
    link: "example",
    version: 1,
    duration: 30,
    start: Date.now() + 86400000,
    revision: 1,
    csrf: "proof",
    conference: "ready",
    state: "needs_review",
    operation: { id: "move", phase: "review", kind: "move" },
  };
  let resolved = false,
    writes = 0;
  await page.route("**/api/v1/manage/**", async (route) => {
    const req = route.request();
    if (req.method() !== "GET") writes++;
    expect(new URL(req.url()).search).toBe("?booking=original");
    return route.fulfill({
      json: resolved
        ? {
            ...receipt,
            version: 2,
            state: "confirmed",
            operation: { ...receipt.operation, phase: "failed" },
          }
        : receipt,
    });
  });
  await page.goto("/manage?booking=original&lang=it");
  await expect(
    page.getByRole("heading", { name: /in verifica con l'organizzatore/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /gestisci|annulla/i }),
  ).toHaveCount(0);
  resolved = true;
  await page
    .getByRole("button", { name: "Aggiorna lo stato della prenotazione" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Prenotazione confermata" }),
  ).toBeVisible();
  expect(writes).toBe(0);
});

for (const lang of ["en", "it"]) {
  test(
    "withdrawn invitations and provider outages have distinct recovery in " +
      lang,
    async ({ page }) => {
      const route = "**/api/v1/invites/withdrawn?*";
      let unavailable = false,
        lookups = 0;
      await page.route(route, (r) => {
        lookups++;
        return r.fulfill({
          status: unavailable ? 404 : 503,
          json: { error: "unavailable" },
        });
      });
      await page.goto("/b/withdrawn?lang=" + lang);
      const retry = page.getByRole("button", {
        name: lang === "en" ? "Retry" : "Riprova",
        exact: true,
      });
      await expect(retry).toBeVisible();
      unavailable = true;
      await retry.click();
      await expect(
        page.getByText(
          lang === "en"
            ? /invitation is no longer available/
            : /invito non è più disponibile/,
        ),
      ).toBeVisible();
      await expect(retry).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /earliest|primo orario/i }),
      ).toHaveCount(0);
      expect(lookups).toBe(2);
    },
  );
}

test.describe("guest-local DST fold", () => {
  test.use({ timezoneId: "America/New_York" });
  test("the second repeated hour and guest draft survive a language change and submit once", async ({
    page,
  }) => {
    const now = Date.parse("2027-11-06T16:00:00Z");
    const slots = [
      Date.parse("2027-11-07T05:30:00Z"),
      Date.parse("2027-11-07T06:30:00Z"),
    ];
    await page.clock.setFixedTime(new Date(now));
    const requests: {
      start: number;
      guest: {
        name: string;
        email: string;
        note: string;
        locale: string;
        zone: string;
      };
    }[] = [];
    const locales: string[] = [];
    await page.route("**/api/v1/invites/fold?*", (r) => {
      const lang = new URL(r.request().url()).searchParams.get("lang")!;
      locales.push(lang);
      return r.fulfill({
        json: {
          id: "example",
          title: lang === "en" ? "Studio visit" : "Visita in studio",
          host: "Studio Loop",
          note: true,
          duration: 30,
          revision: 1,
          horizon: 7,
          paused: false,
        },
      });
    });
    await page.route("**/api/v1/invites/fold/slots?*", (r) =>
      r.fulfill({ json: { slots, until: now + 7 * 86400000, revision: 1 } }),
    );
    await page.route("**/api/v1/draft", (r) =>
      r.fulfill({ json: { csrf: "test" } }),
    );
    await page.route("**/api/v1/invites/fold/book", (r) => {
      requests.push(r.request().postDataJSON());
      return r.fulfill({
        status: 201,
        json: { id: "appointment", phase: "done" },
      });
    });
    await page.route("**/api/v1/status?*", (r) =>
      r.fulfill({
        json: {
          id: "appointment",
          state: "confirmed",
          start: slots[1],
          duration: 30,
          version: 2,
          csrf: "test",
          revision: 1,
          conference: "ready",
          operation: { kind: "create", phase: "done" },
        },
      }),
    );
    await page.goto("/b/fold?lang=en");
    const first = page.getByRole("button", { name: /^01:30.*GMT-4/ });
    const second = page.getByRole("button", { name: /^01:30.*GMT-5/ });
    await expect(first).toHaveText(/GMT-4/);
    await expect(second).toHaveText(/GMT-5/);
    await second.click();
    await page.getByLabel("Name", { exact: true }).fill("Studio Guest");
    await page
      .getByLabel("Email", { exact: true })
      .fill("sample@example.invalid");
    await page
      .getByLabel("Optional note", { exact: true })
      .fill("Studio visit");
    await page.getByRole("combobox", { name: "Language" }).selectOption("it");
    await expect.poll(() => locales.at(-1)).toBe("it");
    await expect(
      page.getByRole("heading", { name: "I tuoi dati" }),
    ).toBeVisible();
    await expect(page.getByLabel("Nome", { exact: true })).toHaveValue(
      "Studio Guest",
    );
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(
      "sample@example.invalid",
    );
    await expect(
      page.getByRole("textbox", { name: "Nota facoltativa", exact: true }),
    ).toHaveValue("Studio visit");
    await expect(page.locator("form")).toContainText(/01:30.*GMT-5/);
    await page.getByRole("button", { name: /Conferma prenotazione/ }).click();
    await expect(
      page.getByRole("heading", { name: "Prenotazione confermata" }),
    ).toBeVisible();
    expect(requests).toHaveLength(1);
    expect(requests[0].start).toBe(slots[1]);
    expect(requests[0].guest).toEqual({
      name: "Studio Guest",
      email: "sample@example.invalid",
      note: "Studio visit",
      zone: "America/New_York",
      locale: "it",
    });
  });
});

for (const lang of ["en", "it"]) {
  test(
    "a one-day empty invitation gives guests a next step in " + lang,
    async ({ page }) => {
      await page.clock.setFixedTime(new Date("2027-01-05T12:00Z"));
      await page.route("**/api/v1/invites/short?*", (r) =>
        r.fulfill({
          json: {
            id: "example",
            title: "Studio",
            host: "Studio Loop",
            duration: 30,
            revision: 1,
            horizon: 1,
          },
        }),
      );
      await page.route("**/api/v1/invites/short/slots?*", (r) =>
        r.fulfill({
          json: {
            slots: [],
            revision: 1,
            until: Date.UTC(2027, 0, 6),
          },
        }),
      );
      await page.goto("/b/short?lang=" + lang);
      await expect(
        page.getByText(
          lang === "en"
            ? /Ask the person who shared the invitation/
            : /Chiedi a chi ti ha inviato l’invito/,
        ),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: /Earlier|Date precedenti/ }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: /Later|Date successive/ }),
      ).toBeDisabled();
    },
  );
}

for (const error of ["booking_unavailable", "slot_changed"]) {
  test(
    "a lost create response recovers the guest-safe reason " + error,
    async ({ page }) => {
      const start = Date.UTC(2027, 0, 6, 12);
      await page.clock.setFixedTime(new Date("2027-01-05T12:00Z"));
      await page.route("**/api/v1/invites/restore?*", (r) =>
        r.fulfill({
          json: {
            id: "example",
            title: "Studio",
            host: "Studio Loop",
            duration: 30,
            revision: 1,
            horizon: 7,
          },
        }),
      );
      await page.route("**/api/v1/invites/restore/slots?*", (r) =>
        r.fulfill({ json: { slots: [start], revision: 1 } }),
      );
      await page.route("**/api/v1/draft", (r) =>
        r.fulfill({ json: { csrf: "test" } }),
      );
      const keys: string[] = [];
      await page.route("**/api/v1/invites/restore/book", (r) => {
        keys.push(r.request().postDataJSON().request);
        return r.abort("connectionreset");
      });
      let receipts = 0;
      await page.route("**/api/v1/status?*", (r) => {
        expect(new URL(r.request().url()).searchParams.get("attempt")).toBe(
          keys[0],
        );
        receipts++;
        return r.fulfill({
          json: {
            id: "booking",
            link: "example",
            state: "failed",
            version: 1,
            duration: 30,
            start,
            csrf: "test",
            revision: 1,
            operation: { kind: "create", phase: "failed", error },
          },
        });
      });
      await page.goto("/b/restore?lang=en");
      const earliest = page.getByRole("button", { name: /Pick earliest/ });
      await earliest.click();
      await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
      await page
        .getByLabel("Email", { exact: true })
        .fill("guest@example.invalid");
      await page.getByRole("button", { name: "Confirm booking" }).click();
      await expect(earliest).toBeVisible();
      const unavailable = /cannot verify availability right now/;
      const stale = /That time changed/;
      await expect(
        page.getByText(error === "slot_changed" ? stale : unavailable),
      ).toBeVisible();
      await expect(
        page.getByText(error === "slot_changed" ? unavailable : stale),
      ).toHaveCount(0);
      await page.getByRole("combobox", { name: "Language" }).selectOption("it");
      await expect(
        page.getByText(
          error === "slot_changed"
            ? /La disponibilità è cambiata/
            : /non possiamo verificare la disponibilità/,
        ),
      ).toBeVisible();
      expect(receipts).toBeGreaterThan(0);
      expect(keys).toHaveLength(1);
    },
  );
}

test("the keyboard disclosure has a visible contrasting outline on every invitation preset", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 840 });
  let theme = "indigo";
  await page.route("**/api/v1/invites/focus?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        title: "Studio",
        host: "Studio Loop",
        welcome: "Welcome to the studio",
        duration: 30,
        revision: 1,
        horizon: 1,
        theme,
      },
    }),
  );
  await page.route("**/api/v1/invites/focus/slots?*", (r) =>
    r.fulfill({ json: { slots: [], revision: 1 } }),
  );
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode });
    for (theme of ["indigo", "plum", "apricot", "raspberry"]) {
      await page.goto("/b/focus?lang=en");
      const summary = page.locator(".compact-welcome summary");
      await expect(summary).toBeVisible();
      await page.getByRole("combobox", { name: "Theme" }).focus();
      await page.keyboard.press("Tab");
      await expect(summary).toBeFocused();
      await expect(summary).toHaveCSS("outline-style", "solid");
      expect(
        await controlContrast(summary, true),
        theme + " " + mode,
      ).toBeGreaterThanOrEqual(3);
    }
  }
});

test("returning from earliest selection restores its date, exact slot and keyboard focus", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2027-01-04T08:00Z"));
  const monday = Date.UTC(2027, 0, 4, 10),
    tuesday = Date.UTC(2027, 0, 5, 14);
  await page.route("**/api/v1/invites/weekday?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        title: "Studio",
        host: "Studio Loop",
        duration: 30,
        revision: 1,
        horizon: 7,
      },
    }),
  );
  await page.route("**/api/v1/invites/weekday/slots?*", (r) =>
    r.fulfill({ json: { slots: [monday, tuesday], revision: 1 } }),
  );
  await page.goto("/b/weekday?lang=en");
  await page.getByRole("button", { name: /Tue/ }).click();
  await page.getByRole("button", { name: /Pick earliest/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("Synthetic Guest");
  await page.getByRole("button", { name: /Change time/ }).press("Enter");
  await expect(
    page.getByRole("button", { name: /Mon/, pressed: true }),
  ).toBeVisible();
  const first = page.locator('[data-slot="' + monday + '"]');
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(first).toContainText("Selected");
  await page.getByRole("button", { name: /Tue/ }).click();
  const later = page.locator('[data-slot="' + tuesday + '"]');
  await expect(later).toHaveAttribute("aria-pressed", "false");
  await later.click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(
    "Synthetic Guest",
  );
  await page.getByRole("combobox", { name: "Language" }).selectOption("it");
  await page.getByRole("button", { name: /Cambia orario/ }).press("Enter");
  await expect(later).toBeFocused();
  await expect(later).toContainText("Selezionato");
  await expect(page.locator('[data-slot][aria-pressed="true"]')).toHaveCount(1);
});

for (const demo of [false, true]) {
  test(
    "guest contact validation is localized and recoverable in the " +
      (demo ? "demo" : "booking form"),
    async ({ page }) => {
      const time = Date.UTC(2027, 0, 6, 12);
      await page.clock.setFixedTime(new Date("2027-01-05T12:00Z"));
      let drafts = 0;
      const submitted: {
        request: string;
        guest: { name: string; email: string };
      }[] = [];
      await page.route("**/api/v1/invites/contact?*", (r) =>
        r.fulfill({
          json: {
            id: "example",
            title: "Studio",
            host: "Studio Loop",
            duration: 30,
            revision: 1,
            horizon: 7,
          },
        }),
      );
      await page.route("**/api/v1/invites/contact/slots?*", (r) =>
        r.fulfill({ json: { slots: [time], revision: 1 } }),
      );
      await page.route("**/api/v1/draft", (r) => {
        drafts++;
        return r.fulfill({ json: { csrf: "test" } });
      });
      await page.route("**/api/v1/invites/contact/book", (r) => {
        submitted.push(r.request().postDataJSON());
        return submitted.length === 1
          ? r.fulfill({
              status: 422,
              json: { error: "invalid_input", fields: ["guest.email"] },
            })
          : r.fulfill({ status: 201, json: { id: "booking", phase: "done" } });
      });
      await page.route("**/api/v1/status?*", (r) =>
        r.fulfill({
          json: {
            id: "booking",
            state: "confirmed",
            start: time,
            version: 1,
            duration: 30,
            operation: { kind: "create", phase: "done" },
          },
        }),
      );
      await page.goto(demo ? "/demo/?lang=en" : "/b/contact?lang=en");
      await page.getByRole("button", { name: /Pick earliest/ }).click();
      const name = page.getByRole("textbox", { name: "Name", exact: true });
      const email = page.getByRole("textbox", { name: "Email", exact: true });
      await name.fill("   ");
      await email.fill("guest@example");
      await page.getByRole("button", { name: "Confirm booking" }).click();
      await expect(name).toBeFocused();
      await expect(name).toHaveAttribute("aria-invalid", "true");
      await expect(name).toHaveAccessibleDescription(/Enter a name/);
      await expect(email).toHaveAccessibleDescription(/complete email address/);
      await page.getByRole("combobox", { name: "Language" }).selectOption("it");
      const nome = page.getByRole("textbox", { name: "Nome", exact: true });
      await expect(nome).toHaveAccessibleDescription(/Inserisci un nome/);
      await expect(email).toHaveAccessibleDescription(
        /indirizzo email completo/,
      );
      expect(drafts).toBe(0);
      expect(submitted).toHaveLength(0);
      await nome.fill("  Studio Guest  ");
      await email.fill("GUEST@example.invalid");
      const confirm = page.getByRole("button", {
        name: "Conferma prenotazione",
      });
      await confirm.click();
      if (!demo) {
        await expect(email).toBeFocused();
        await expect(email).toHaveAccessibleDescription(
          /indirizzo email completo/,
        );
        await expect(nome).toHaveValue("  Studio Guest  ");
        await expect(page.getByRole("button", { name: "Riprova" })).toHaveCount(
          0,
        );
        await email.fill("CONTACT@example.invalid");
        await confirm.click();
      }
      await expect(
        page.getByRole("heading", { name: "Prenotazione confermata" }),
      ).toBeVisible();
      if (demo) {
        expect(drafts).toBe(0);
        expect(submitted).toHaveLength(0);
      } else {
        expect(submitted).toHaveLength(2);
        expect(submitted[0].request).not.toBe(submitted[1].request);
        expect(submitted[1].guest).toMatchObject({
          name: "Studio Guest",
          email: "contact@example.invalid",
        });
      }
    },
  );
}

test("localized homepage referral links match in server and hydrated HTML", async ({
  page,
}) => {
  const links = {
    en: [
      "https://carlocaprini.com/work/?utm_source=overlap&utm_medium=referral&utm_campaign=public_pages&utm_content=home_en_contact",
      "https://carlocaprini.com/?utm_source=overlap&utm_medium=referral&utm_campaign=public_pages&utm_content=home_en_creator",
    ],
    it: [
      "https://carlocaprini.com/work/?utm_source=overlap&utm_medium=referral&utm_campaign=public_pages&utm_content=home_it_contact",
      "https://carlocaprini.com/?utm_source=overlap&utm_medium=referral&utm_campaign=public_pages&utm_content=home_it_creator",
    ],
  };
  for (const lang of ["en", "it"] as const) {
    const path = lang === "en" ? "/" : "/it/";
    const response = await page.request.get(
      path + "?utm_source=synthetic&utm_content=unrelated",
    );
    const html = await response.text();
    const serverLinks = await page.evaluate((source) => {
      const document = new DOMParser().parseFromString(source, "text/html");
      return [
        document.querySelector("#business a")?.getAttribute("href"),
        document
          .querySelector(".home-footer a[href^='https://carlocaprini.com/']")
          ?.getAttribute("href"),
      ];
    }, html);
    expect(serverLinks).toEqual(links[lang]);
    await page.goto(path + "?utm_source=synthetic&utm_content=unrelated");
    await expect(page.locator("#business a")).toHaveAttribute(
      "href",
      links[lang][0],
    );
    await expect(
      page.locator(".home-footer").getByRole("link", { name: "Carlo Caprini" }),
    ).toHaveAttribute("href", links[lang][1]);
    await page
      .locator(".home-footer select")
      .first()
      .selectOption(lang === "en" ? "it" : "en");
    const other = lang === "en" ? "it" : "en";
    await expect(page.locator("#business a")).toHaveAttribute(
      "href",
      links[other][0],
    );
    await expect(
      page.locator(".home-footer").getByRole("link", { name: "Carlo Caprini" }),
    ).toHaveAttribute("href", links[other][1]);
  }
  await page.goto("/?lang=it&utm_source=synthetic");
  await expect(page).toHaveURL(/\/it\//);
  await expect(page.locator("#business a")).toHaveAttribute(
    "href",
    links.it[0],
  );
  await expect(
    page.locator(".home-footer").getByRole("link", { name: "Carlo Caprini" }),
  ).toHaveAttribute("href", links.it[1]);
});

test("homepage navigation, preferences and static content work across viewports", async ({
  page,
}) => {
  await page.goto("/it/");
  const footer = page.getByRole("contentinfo");
  for (const width of [320, 390, 768, 900, 1024, 1280]) {
    await page.setViewportSize({ width, height: 840 });
    await page.evaluate(() => document.fonts.ready);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(page.locator(".home-hero img")).toBeVisible();
    expect(
      await page.locator(".home-hero img").evaluate((image) => {
        const bounds = image.getBoundingClientRect();
        return (
          bounds.width > 0 &&
          bounds.height > 0 &&
          bounds.left >= 0 &&
          bounds.right <= innerWidth
        );
      }),
    ).toBe(true);
  }
  await expect(
    page.getByRole("banner").getByRole("link", { name: "GitHub", exact: true }),
  ).toHaveAttribute("href", /github\.com\/[^/]+\/overlap$/);
  await page.getByRole("link", { name: "Come funziona", exact: true }).click();
  await expect(
    page.getByRole("heading", {
      name: "Pensato per il modo in cui gestisci il tuo tempo",
    }),
  ).toBeInViewport();
  await expect(
    footer.getByRole("link", { name: "Carlo Caprini" }),
  ).toHaveAttribute(
    "href",
    "https://carlocaprini.com/?utm_source=overlap&utm_medium=referral&utm_campaign=public_pages&utm_content=home_it_creator",
  );
  await footer.getByRole("combobox", { name: "Tema" }).selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  await footer.getByRole("combobox", { name: "Lingua" }).selectOption("en");
  await expect(
    page.getByRole("heading", { name: "Made for the way you spend your time" }),
  ).toBeVisible();
  await expect(
    page.locator(".home-hero").getByRole("link", { name: "Try the demo" }),
  ).toHaveAttribute("href", "/demo/");
  await expect(page).toHaveTitle("Overlap — booking links and focus time");
  await expect(
    page.getByRole("link", { name: "Read the installation guide" }),
  ).toHaveAttribute("href", "/guides/install/");
  await page.reload();
  await expect(footer.getByLabel("Theme")).toHaveValue("dark");
  for (const [url, heading] of [
    ["/", "Made for the way you spend your time"],
    ["/it/", "Pensato per il modo in cui gestisci il tuo tempo"],
  ]) {
    const response = await page.request.get(url);
    const html = await response.text();
    expect(html).toContain(heading);
    expect(html).not.toMatch(/simulat|synthe|sintetic|di test/i);
    expect(html).not.toContain("/home-fixtures/availability.png");
    expect(html).toContain('id="focus-time"');
    expect(html).toContain(
      url === "/"
        ? "iCloud focus writing is experimental"
        : "La scrittura del tempo di concentrazione su iCloud è sperimentale",
    );
    expect(html).toContain(
      url === "/"
        ? "calendars you explicitly selected"
        : "calendari che hai selezionato esplicitamente",
    );
    expect(html).toContain('name="description"');
    expect(html).toContain('property="og:title"');
    expect(html).toContain('name="twitter:description"');
    expect(html).toContain('rel="canonical"');
    expect(html).toContain('hreflang="en"');
    expect(html).toContain('hreflang="it"');
  }
  await page.getByRole("link", { name: "Read the MCP guide" }).click();
  await expect(
    page.getByRole("heading", { name: "Delegated MCP access" }),
  ).toBeVisible();
  await expect(page.getByLabel("Theme")).toHaveValue("dark");
  await expect(page.locator("html")).toHaveAttribute("data-mode", "dark");
  await expect(
    page.getByRole("navigation", { name: "Related guides" }),
  ).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
  ).toEqual([]);
  await page.getByRole("link", { name: "Installation guide" }).click();
  await expect(
    page.getByRole("heading", { name: "Manual installation" }),
  ).toBeVisible();
  await page
    .getByRole("link", {
      name: "connect your agent and list your booking links",
    })
    .click();
  await expect(page).toHaveURL(/\/guides\/mcp\/$/);
  await expect(
    page.getByRole("heading", { name: "List your booking links" }),
  ).toBeVisible();
  const privateShell = await page.request.get("/admin");
  expect(await privateShell.text()).not.toContain('class="home-footer"');
});

test("Control Center navigation and form rows fit narrow screens", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto("/admin");
  await page
    .getByLabel("Owner password")
    .fill(process.env.OVERLAP_TEST_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  const chooser = page.getByRole("combobox", {
    name: "Control Center section",
  });
  await expect(chooser).toBeVisible();
  for (const tab of [
    "Overview",
    "Links",
    "Availability",
    "Bookings",
    "Calendars",
    "Profile",
    "Agent access",
    "Activity",
    "Configuration",
  ]) {
    await chooser.selectOption(tab);
    await expect(page.locator(".admin-content h2")).toBeVisible();
    if (tab === "Availability") {
      const row = page.locator(".weekday").first();
      await row.getByRole("button", { name: "Add window" }).click();
      const bounds = await row.locator(".window-row").first().boundingBox();
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      tab,
    ).toBe(true);
  }
  await chooser.selectOption("Overview");
  await page.setViewportSize({ width: 1200, height: 850 });
  await expect(chooser).toBeHidden();
  await expect(
    page
      .getByRole("navigation", { name: "Control Center sections" })
      .getByRole("button", { name: "Overview", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  const today = await page
      .getByRole("region", { name: "Today", exact: true })
      .boundingBox(),
    next = await page
      .getByRole("region", { name: "After today", exact: true })
      .boundingBox(),
    settings = await page.locator(".overview-settings").boundingBox();
  expect(next!.y - (today!.y + today!.height)).toBeGreaterThanOrEqual(16);
  expect(settings!.y - (next!.y + next!.height)).toBeGreaterThanOrEqual(16);
});

test("mobile guests see a choice immediately and can correct the displayed time zone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.setFixedTime(new Date("2027-01-05T07:00Z"));
  await page.goto("/it/demo/");
  const firstSlot = page.locator("[data-slot]").first();
  await expect(firstSlot).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(firstSlot).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: /Data e fuso/ }).click();
  const zone = page.getByLabel("Fuso orario");
  await zone.fill("Roma");
  await zone.press("Tab");
  await expect(page.getByRole("alert")).toContainText("UTC");
  await zone.fill("Europe/Rome");
  await page.getByRole("button", { name: /Data e fuso/ }).click();
  await expect(page.getByRole("button", { name: /Data e fuso/ })).toContainText(
    "Rome · UTC+1",
  );
  await page.locator(".quick-time button").click();
  await page.getByLabel("Nome", { exact: true }).fill("Demo");
  await page.getByLabel("Email", { exact: true }).fill("demo@example.invalid");
  await zone.fill("Invalid/Zone");
  await page.getByRole("button", { name: "Conferma prenotazione" }).click();
  await expect(zone).toBeFocused();
  await expect(page.getByRole("alert")).toContainText("Europe/Rome");
  await zone.fill("Europe/Rome");
  await page.getByRole("button", { name: "Conferma prenotazione" }).click();
  await expect(
    page.getByRole("heading", { name: "Prenotazione confermata" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Annulla prenotazione" }).click();
  await page.getByRole("button", { name: "Conferma annullamento" }).click();
  await expect(
    page.getByRole("heading", { name: "Prenotazione annullata" }),
  ).toBeFocused();
});

test("owner can resolve a schedule conflict, protect a draft and share in the saved language", async ({
  page,
  context,
}) => {
  const { host } = emptyConfig();
  host.paused = false;
  host.calendars.destination = "primary";
  const config = defaultLink();
  config.enabled = true;
  config.shareLocale = "it";
  await page.route("**/api/v1/admin/state*", (r) =>
    r.fulfill({
      json: {
        host,
        links: [{ id: "sample", key: "example", config }],
        health: [
          {
            provider: "google",
            health: "reauth_required",
            checked: Date.UTC(2027, 0, 1),
            sources: [],
          },
        ],
        csrf: "test",
        usage: { day: null, week: null },
        agenda: {
          asOf: Date.UTC(2027, 0, 5, 12),
          until: Date.UTC(2027, 0, 6),
          today: [],
          next: null,
          review: 1,
          firstReview: "sample",
        },
        upcoming: [],
        recoveryCount: 1,
        recovery: [],
        revision: 1,
      },
    }),
  );
  await page.goto("/admin");
  await expect(
    page.getByRole("region", { name: "Needs your attention" }),
  ).toContainText("Reconnect Google Calendar");
  await page.getByText("Booking settings", { exact: false }).first().click();
  await expect(page.locator(".overview-settings")).toContainText(
    "last checked",
  );
  await page.getByRole("button", { name: "Reconnect Google Calendar" }).click();
  await expect(
    page.getByRole("heading", { name: "Calendar connections" }),
  ).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Control Center sections" });
  await nav.getByRole("button", { name: "Availability" }).click();
  const add = page.getByRole("button", { name: "Add date exception" });
  await add.click();
  await add.click();
  await page.getByRole("button", { name: "Save availability" }).click();
  await expect(page.getByRole("alert")).toContainText(
    /Exception 1 .*overlaps exception 2/,
  );
  await expect(page.getByLabel("From", { exact: true }).first()).toBeFocused();
  await expect(page.getByLabel("From", { exact: true }).last()).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await page.getByRole("button", { name: "Remove exception" }).last().click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Add window for Monday" }),
  ).toBeVisible();
  await nav.getByRole("button", { name: "Links" }).click();
  await expect(page.getByLabel("Share language")).toHaveValue("it");
  await expect(
    page.getByRole("link", { name: "Open invitation" }),
  ).toHaveAttribute("href", /lang=it$/);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy URL" }).click();
  await expect(page.getByRole("status")).toHaveText("URL copied.");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByLabel("Invitation title").fill("Unsaved title");
  page.once("dialog", (dialog) => dialog.dismiss());
  await nav.getByRole("button", { name: "Calendars" }).click();
  await expect(page.getByLabel("Invitation title")).toHaveValue(
    "Unsaved title",
  );
  page.once("dialog", (dialog) => dialog.accept());
  await nav.getByRole("button", { name: "Agent access" }).click();
  await expect(
    page.getByRole("checkbox", { name: /guest contact details/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: /agent connection guide/ }),
  ).toHaveAttribute("href", "/guides/mcp/");
});

test("homepage presents focus and guest visuals in both languages", async ({
  page,
}) => {
  for (const [url, locale, subtitle, heading, alt, phoneAlt, caption, demo] of [
    [
      "/",
      "en",
      "Booking links for guests. Focus time with your agent.",
      "Focus time, with your agent",
      "A consultation booking page showing 60-minute appointments and available times.",
      "Guest booking page on a phone showing available times.",
      "Choose a time on your phone.",
      "Try the booking demo",
    ],
    [
      "/it/",
      "it",
      "Link di prenotazione per gli ospiti. Tempo di concentrazione con il tuo agente.",
      "Tempo di concentrazione, con il tuo agente",
      "Pagina di prenotazione per una consulenza di 60 minuti con gli orari disponibili.",
      "Pagina di prenotazione su telefono con gli orari disponibili.",
      "Scegli un orario dal telefono.",
      "Prova la demo di prenotazione",
    ],
  ]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { name: subtitle })).toBeVisible();
    await expect(
      page.locator("#focus-time").getByRole("heading", { name: heading }),
    ).toBeVisible();
    await expect(page.locator(".home-hero img")).toHaveAttribute(
      "src",
      `/home-fixtures/consultation-${locale}.png`,
    );
    await expect(page.locator(".home-hero img")).toHaveAttribute("alt", alt);
    await expect(page.locator(".home-phones img")).toHaveAttribute(
      "src",
      `/home-fixtures/mobile-${locale}.png`,
    );
    await expect(page.locator(".home-phones img")).toHaveAttribute(
      "alt",
      phoneAlt,
    );
    await expect(page.locator(".home-phones figcaption")).toHaveText(caption);
    await expect(page.getByRole("link", { name: demo })).toHaveAttribute(
      "href",
      locale === "it" ? "/it/demo/" : "/demo/",
    );
    await expect(page.locator('a[href^="/home-fixtures/"]')).toHaveCount(0);
    await expect(
      page.locator(
        'img[src*="availability.png"], img[src*="intro-"], img[src*="receipt-"]',
      ),
    ).toHaveCount(0);
    await expect(page.locator(".homepage")).not.toContainText(
      /simulat|synthe|sintetic|di test/i,
    );
  }
});

test("homepage mobile navigation and demo work without animation", async ({
  page,
  browser,
}) => {
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto("/it/");
    await expect(page.locator(".home-phones figure")).toHaveCount(1);
    await expect(page.locator('a[href^="/home-fixtures/"]')).toHaveCount(0);
    await expect(page.locator(".home-hero img")).toHaveAttribute(
      "src",
      "/home-fixtures/consultation-it.png",
    );
    await expect(page.locator(".home-phones img")).toHaveAttribute(
      "src",
      "/home-fixtures/mobile-it.png",
    );
    await page.getByText("Menu", { exact: true }).focus();
    await page.keyboard.press("Enter");
    await page
      .getByRole("link", { name: "Disponibilità", exact: true })
      .click();
    await expect(page.locator("#availability")).toBeInViewport();
    await page
      .getByRole("link", { name: "Tempo di concentrazione", exact: true })
      .click();
    await expect(page.locator("#focus-time")).toBeInViewport();
    expect(
      (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
    ).toEqual([]);
    await page
      .locator(".home-hero")
      .getByRole("link", { name: "Prova la demo" })
      .click();
    await expect(page).toHaveURL(/\/it\/demo\//);
  }
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 320, height: 700 },
  });
  const noJs = await context.newPage();
  await noJs.goto("/it/");
  await noJs.getByText("Menu", { exact: true }).click();
  await noJs.getByRole("link", { name: "Disponibilità", exact: true }).click();
  await expect(noJs).toHaveURL(/#availability$/);
  await expect(noJs.locator("#availability")).toBeInViewport();
  await context.close();
});

test("month checks only the chosen week and preserves filtered dates and UTC selection", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2027-01-04T07:00Z"));
  const reads: string[] = [];
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        revision: 1,
        host: "Studio Loop",
        title: "Meeting",
        duration: 30,
        horizon: 35,
      },
    }),
  );
  await page.route("**/api/v1/invites/example/slots?*", async (r) => {
    const day = new URL(r.request().url()).searchParams.get("date")!;
    reads.push(day);
    if (day === "2027-01-11") await delayed;
    const start = Date.parse(day + "T09:00Z");
    await r.fulfill({
      json: {
        revision: 1,
        until: Date.parse("2027-02-08T00:00Z"),
        slots: [start, start + 86400000, start + 86400000 + 6 * 3600000],
      },
    });
  });
  await page.goto("/b/example?lang=en");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const day = (d: string) => page.locator('[data-day="' + d + '"]');
  await expect(page.locator("[data-day]")).toHaveCount(7);
  await expect(day("2027-01-05")).toHaveAccessibleDescription(/2 starts/);
  await expect(day("2027-01-07")).toHaveAttribute("data-state", "empty");
  await expect(day("2027-01-07")).toBeDisabled();
  await expect(day("2027-01-07")).toHaveAttribute("aria-pressed", "false");
  for (const mode of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: mode });
    const colors = await day("2027-01-07").evaluate((element) => ({
      day: getComputedStyle(element.querySelector("strong")!).color,
      text: getComputedStyle(element).color,
      available: getComputedStyle(
        document.querySelector('[data-day="2027-01-05"] strong')!,
      ).color,
      background: getComputedStyle(element).backgroundColor,
      availableBackground: getComputedStyle(
        document.querySelector('[data-day="2027-01-05"]')!,
      ).backgroundColor,
    }));
    expect(colors.day).toBe(colors.text);
    expect(colors.day).not.toBe(colors.available);
    expect(colors.background).not.toBe(colors.availableBackground);
  }
  await day("2027-01-07").dispatchEvent("click");
  await expect(day("2027-01-07")).toHaveAttribute("aria-pressed", "false");
  expect(reads).toEqual(["2027-01-04"]);
  await expect(page.getByText(/0: no times/)).toBeVisible();
  await button("Month").click();
  await expect(page.locator("[data-day]")).toHaveCount(31);
  await expect(day("2027-01-03")).toHaveAccessibleDescription(
    /Outside booking window/,
  );
  await expect(day("2027-01-03")).toHaveAttribute("data-state", "outside");
  await expect(day("2027-01-03")).toBeDisabled();
  await expect(day("2027-01-07")).toHaveAccessibleDescription(/No starts/);
  await expect(day("2027-01-07")).toHaveAttribute("data-state", "empty");
  await expect(day("2027-01-19")).toHaveAccessibleDescription(
    /Check availability/,
  );
  await expect(day("2027-01-19")).toHaveAttribute("data-state", "unknown");
  expect(reads).toEqual(["2027-01-04"]);
  await day("2027-01-12").click();
  await expect(day("2027-01-12")).toHaveAccessibleDescription(/Checking/);
  await expect(day("2027-01-12")).toHaveAttribute("data-state", "checking");
  await expect.poll(() => reads.length).toBe(2);
  await day("2027-01-19").click();
  await expect(day("2027-01-19")).toHaveAccessibleDescription(/2 starts/);
  release();
  await expect(page.locator("[data-slot]")).toHaveCount(2);
  await day("2027-01-18").click();
  await expect(day("2027-01-18")).toHaveAttribute("aria-pressed", "true");
  await button("Afternoon").click();
  await expect(day("2027-01-18")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("[data-slot]")).toHaveCount(0);
  await expect(page.getByText(/No matching times on this date/)).toBeVisible();
  await expect(day("2027-01-19")).toHaveAccessibleDescription(
    /1 start.*Afternoon/,
  );
  await expect(day("2027-01-18")).toBeDisabled();
  await expect(day("2027-01-18")).toHaveAccessibleDescription(
    /No starts.*Afternoon/,
  );
  await expect(day("2027-01-18")).toHaveAttribute("data-state", "empty");
  await day("2027-01-19").click();
  await button("Week").click();
  await expect(day("2027-01-19")).toHaveAttribute("aria-pressed", "true");
  const selected = page.locator("[data-slot]").first();
  const utc = await selected.getAttribute("data-slot");
  await selected.click();
  await expect(page.locator(".appointment-summary")).toContainText("30 min");
  await page.getByLabel("Name", { exact: true }).fill("Demo");
  await page.getByRole("button", { name: /Change time/ }).click();
  await expect(selected).toBeFocused();
  await button("Morning").click();
  await expect(button("Clear selection")).toBeVisible();
  await button("Afternoon").click();
  await expect(selected).toHaveAttribute("data-slot", utc!);
  await selected.click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Demo");
  await page.getByRole("button", { name: /Change time/ }).click();
  await button("Month").click();
  await button("Later dates").click();
  await expect(day("2027-02-08")).toBeDisabled();
  await expect(button("Later dates")).toBeDisabled();
  await expect(page.locator("[data-slot]")).toHaveCount(0);
  expect(reads).toEqual(["2027-01-04", "2027-01-11", "2027-01-18"]);
  await page.setViewportSize({ width: 320, height: 568 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
  ).toEqual([]);
});

test("calendar download follows a synthetic booking through a move and cancellation without network writes", async ({
  page,
}) => {
  const calls: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/")) calls.push(r.method());
  });
  await page.goto("/it/demo/");
  await page.locator(".quick-time button").click();
  await page.getByLabel("Nome", { exact: true }).fill("Demo");
  await page.getByLabel("Email", { exact: true }).fill("guest@example.invalid");
  await page.getByRole("button", { name: "Conferma prenotazione" }).click();
  const download = page.getByRole("button", {
    name: "Aggiungi al calendario (.ics)",
  });
  async function file() {
    const [item] = await Promise.all([
      page.waitForEvent("download"),
      download.click(),
    ]);
    expect(item.suggestedFilename()).toBe("overlap.ics");
    const stream = await item.createReadStream();
    return String(
      await stream!.toArray().then((chunks) => Buffer.concat(chunks)),
    );
  }
  const created = await file();
  expect(created).toContain("SUMMARY:Appuntamento");
  expect(created).not.toContain("guest@example.invalid");
  await page.getByRole("button", { name: "Sposta", exact: true }).click();
  await page.locator("[data-slot]").last().click();
  await page.getByRole("button", { name: "Conferma spostamento" }).click();
  const moved = await file();
  expect(moved.match(/^UID:.+/m)?.[0]).toBe(created.match(/^UID:.+/m)?.[0]);
  expect(moved.match(/^DTSTART:.+/m)?.[0]).not.toBe(
    created.match(/^DTSTART:.+/m)?.[0],
  );
  await page.getByRole("button", { name: "Annulla prenotazione" }).click();
  await page.getByRole("button", { name: "Conferma annullamento" }).click();
  await expect(download).toHaveCount(0);
  expect(calls).toEqual([]);
});

test("scripted path to details for earliest and a date two weeks ahead", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2027-01-04T07:00Z"));
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  for (const [path, expected] of [
    ["earliest", 1],
    ["week", 4],
    ["month", 3],
  ] as const) {
    await page.goto("/demo/?lang=en");
    await expect(page.locator("[data-slot]").first()).toBeVisible();
    let clicks = 0;
    async function click(locator: Locator) {
      await locator.click();
      clicks++;
    }
    if (path === "earliest") await click(page.locator(".quick-time button"));
    else {
      if (path === "week") {
        await click(button("Later dates"));
        await click(button("Later dates"));
      } else await click(button("Month"));
      await click(page.locator('[data-day="2027-01-19"]'));
      await click(page.locator("[data-slot]").first());
    }
    await expect(
      page.getByRole("heading", { name: "Your details" }),
    ).toBeFocused();
    expect(clicks).toBe(expected);
  }
});

test("month expiry makes old zeroes checkable and keeps keyboard focus through lookup outcomes", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2027-01-04T07:00Z") });
  let mode = "first",
    reads = 0;
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        revision: 1,
        host: "Studio Loop",
        title: "Meeting",
        duration: 30,
        horizon: 30,
      },
    }),
  );
  await page.route("**/api/v1/invites/example/slots?*", async (r) => {
    reads++;
    if (mode === "error")
      return r.fulfill({ status: 503, json: { error: "unavailable" } });
    const slots =
      mode === "empty"
        ? []
        : [
            Date.parse(
              mode === "first" ? "2027-01-04T09:00Z" : "2027-01-05T13:00Z",
            ),
          ];
    await r.fulfill({
      json: { revision: 1, slots, until: Date.parse("2027-02-01T00:00Z") },
    });
  });
  await page.goto("/b/example?lang=en");
  await page.getByRole("button", { name: "Month", exact: true }).click();
  const day = page.locator('[data-day="2027-01-05"]');
  await expect(day).toHaveAccessibleDescription(/No starts/);
  for (const result of ["open", "empty", "error"]) {
    mode = result;
    await page.clock.fastForward(16_000);
    await expect(day).toHaveAccessibleDescription(/Check availability/);
    await expect(page.locator("[data-slot]")).toHaveCount(0);
    const before = reads;
    await day.focus();
    await day.press("Enter");
    await expect.poll(() => reads).toBe(before + 1);
    if (result === "error")
      await expect(
        page.getByRole("button", { name: "Retry", exact: true }),
      ).toBeVisible();
    else
      await expect(day).toHaveAccessibleDescription(
        result === "open" ? /1 start/ : /No starts/,
      );
    await expect(day).toBeFocused();
  }
});

test("a retained receipt rechecks the verified interval and cancellation before downloading", async ({
  page,
}) => {
  const old = Date.parse("2027-11-07T05:30Z");
  const latest = {
    id: "original",
    version: 2,
    state: "confirmed",
    duration: 30,
    start: old,
    revision: 1,
    csrf: "proof",
    conference: "ready",
    operation: { kind: "move", phase: "failed" },
  };
  const calls: string[] = [];
  await page.route("**/api/v1/status?attempt=example", (r) => {
    calls.push(r.request().method());
    return r.fulfill({ json: latest });
  });
  await page.goto("/status?attempt=example&lang=en");
  const button = page.getByRole("button", { name: "Add to calendar (.ics)" });
  async function download() {
    const [item] = await Promise.all([
      page.waitForEvent("download"),
      button.click(),
    ]);
    const stream = await item.createReadStream();
    return Buffer.concat(await stream!.toArray()).toString();
  }
  expect(await download()).toContain("DTSTART:20271107T053000Z");
  latest.start += 3600000;
  latest.version++;
  latest.operation.phase = "done";
  expect(await download()).toContain("DTSTART:20271107T063000Z");
  const extra: string[] = [];
  page.on("download", (d) => extra.push(d.suggestedFilename()));
  latest.state = "cancelled";
  await button.click();
  await expect(
    page.getByRole("heading", { name: "Booking cancelled" }),
  ).toBeVisible();
  await expect(button).toHaveCount(0);
  expect(calls).toEqual(["GET", "GET", "GET", "GET"]);
  expect(extra).toEqual([]);
});

test("compact guest timezone reflects the offset at the displayed appointment", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [date, offset] of [
    ["2027-01-04", "UTC+1"],
    ["2027-07-04", "UTC+2"],
  ]) {
    await page.clock.setFixedTime(new Date(date + "T07:00Z"));
    await page.goto("/it/demo/");
    await expect(page.locator("[data-slot]").first()).toBeVisible();
    const advanced = page.getByRole("button", { name: /Data e fuso/ });
    await advanced.click();
    await page.getByLabel("Fuso orario").fill("Europe/Rome");
    await advanced.click();
    await expect(advanced).toContainText("Rome · " + offset);
  }
});

test("returning after month expiry rechecks once and focuses the exact time or recovery action", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2027-01-04T07:00Z") });
  const instant = Date.parse("2027-01-04T10:00Z");
  const reads: string[] = [];
  let available = true;
  await page.route("**/api/v1/invites/example?*", (r) =>
    r.fulfill({
      json: {
        id: "example",
        revision: 1,
        host: "Studio Loop",
        title: "Meeting",
        duration: 30,
        horizon: 30,
      },
    }),
  );
  await page.route("**/api/v1/invites/example/slots?*", (r) => {
    reads.push(new URL(r.request().url()).searchParams.get("date")!);
    return r.fulfill({
      json: {
        revision: 1,
        slots: available ? [instant] : [],
        until: Date.parse("2027-02-01T00:00Z"),
      },
    });
  });
  await page.goto("/b/example?lang=en");
  await page.getByRole("button", { name: "Month", exact: true }).click();
  const day = page.locator('[data-day="2027-01-04"]');
  const slot = page.locator('[data-slot="' + instant + '"]');
  await slot.focus();
  await page.clock.fastForward(16_000);
  await expect(day).toBeFocused();
  await day.press("Enter");
  await expect(slot).toBeVisible();
  for (const keep of [true, false]) {
    await slot.click();
    await page.getByLabel("Name", { exact: true }).fill("Demo");
    await page.clock.fastForward(16_000);
    const before = reads.length;
    available = keep;
    await page.getByRole("button", { name: /Change time/ }).click();
    if (keep) {
      await expect(slot).toBeFocused();
      await expect(slot).toHaveAttribute("aria-pressed", "true");
    } else {
      await expect(
        page.getByText("Your selected time is no longer available.", {
          exact: false,
        }),
      ).toBeVisible();
      const clear = page.getByRole("button", { name: "Clear selection" });
      await expect(clear).toBeFocused();
      await clear.press("Enter");
      await expect(
        page.getByRole("heading", { name: "Find a time" }),
      ).toBeFocused();
    }
    expect(reads.slice(before)).toEqual(["2027-01-04"]);
  }
});

test("scoped management download respects verified repair and the minimal cancellation response", async ({
  page,
}) => {
  const receipt = {
    id: "original",
    version: 2,
    state: "needs_review",
    duration: 30,
    start: Date.parse("2027-03-04T09:00Z"),
    revision: 1,
    csrf: "proof",
    conference: "ready",
    operation: { kind: "repair", phase: "review" },
  };
  let cancelled = false;
  const calls: string[] = [],
    downloads: string[] = [];
  page.on("download", (d) => downloads.push(d.suggestedFilename()));
  await page.route("**/api/v1/manage/status*", (r) => {
    calls.push(r.request().method() + " " + new URL(r.request().url()).search);
    return r.fulfill({
      json: cancelled
        ? { state: "cancelled", csrf: "proof", revision: 2 }
        : receipt,
    });
  });
  await page.goto("/manage?booking=original&lang=en");
  const button = page.getByRole("button", { name: "Add to calendar (.ics)" });
  await expect(
    page.getByRole("heading", { name: "The host is reviewing your booking" }),
  ).toBeVisible();
  await expect(button).toHaveCount(0);
  receipt.state = "confirmed";
  receipt.operation.phase = "failed";
  await page.getByRole("button", { name: "Refresh booking status" }).click();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    button.click(),
  ]);
  const contents = Buffer.concat(
    await (await file.createReadStream())!.toArray(),
  ).toString();
  expect(contents).toContain("DTSTART:20270304T090000Z");
  cancelled = true;
  await button.click();
  await expect(
    page.getByRole("heading", { name: "Booking cancelled" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /calendar|Reschedule|Cancel booking/ }),
  ).toHaveCount(0);
  expect(downloads).toEqual(["overlap.ics"]);
  expect(calls).toEqual(Array(4).fill("GET ?booking=original"));
});

test("owner can read today's agenda and open the exact booking from a phone", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.profile.zone = "Europe/Rome";
  host.paused = false;
  host.calendars.destination = "dest";
  host.schedule.weekly = Array.from({ length: 7 }, () => [[540, 1020]]);
  const now = Date.parse("2027-01-05T08:15Z");
  const meeting = {
    id: "meeting",
    title: "Project discussion",
    start: now - 15 * 60000,
    duration: 60,
    state: "confirmed",
  };
  const next = {
    ...meeting,
    id: "next-day",
    title: "Design review",
    start: now + 86400000,
  };
  const snapshot = {
    host,
    links: [{ config: { ...defaultLink(), enabled: true } }],
    usage: { day: null, week: null },
    health: [
      {
        provider: "google",
        health: "verified",
        checked: now,
        sources: [
          { id: "dest", available: true, owner: true, health: "verified" },
        ],
      },
    ],
    recoveryCount: 1,
    recovery: [],
    csrf: "test",
    agenda: {
      asOf: now,
      until: Date.parse("2027-01-05T23:00Z"),
      today: [
        meeting,
        {
          ...meeting,
          id: "later-today",
          title: "Planning session",
          start: now + 2 * 3600000,
        },
      ],
      next,
      review: 0,
      firstReview: null,
    },
  };
  const calls: string[] = [];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/v1/version")
      return route.fulfill({ json: { version: null } });
    calls.push(url.pathname);
    if (url.pathname.endsWith("/admin/state"))
      return route.fulfill({ json: snapshot });
    expect(url.pathname).toBe("/api/v1/admin/tools/get_booking");
    expect(route.request().postDataJSON()).toEqual({ id: "meeting" });
    return route.fulfill({
      json: {
        ...meeting,
        guest: {},
        presentation: { title: meeting.title },
        destination: "dest",
        version: 1,
        conference: "ready",
      },
    });
  });
  await page.setViewportSize({ width: 320, height: 760 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.goto("/admin");
  const agenda = page.getByRole("region", { name: "Today", exact: true });
  await expect(agenda).toContainText("09:00 – 10:00");
  await expect(
    agenda.getByRole("listitem").filter({ hasText: "Project discussion" }),
  ).toContainText("In progress");
  await expect(
    agenda.getByRole("listitem").filter({ hasText: "Planning session" }),
  ).toContainText("Next appointment");
  await expect(page.getByText("Design review", { exact: true })).toHaveCount(1);
  await expect(
    page.getByRole("region", { name: "Needs your attention" }),
  ).toHaveCount(0);
  await expect(page.getByRole("region", { name: "After today" })).toContainText(
    "Design review",
  );
  await expect(page.getByText(/processing 1 booking change/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    (await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id),
  ).toEqual([]);
  const view = agenda.getByRole("button", {
    name: /View booking · Project discussion/,
  });
  await view.focus();
  await view.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Booking details" }),
  ).toBeFocused();
  await expect(
    page.getByRole("heading", { name: /Project discussion/ }),
  ).toBeVisible();
  expect(calls).toEqual([
    "/api/v1/admin/state",
    "/api/v1/admin/tools/get_booking",
  ]);
});

test("owner can consult a fresh agenda without losing drafts or changing their original revision", async ({
  page,
}) => {
  const { host } = emptyConfig();
  let revision = 1;
  let rejectNextRead = false;
  const now = Date.parse("2027-01-05T12:00Z");
  await page.route("**/api/v1/admin/state*", (route) => {
    if (rejectNextRead) {
      rejectNextRead = false;
      return route.fulfill({ status: 503, json: { error: "unavailable" } });
    }
    return route.fulfill({
      json: {
        host,
        revision,
        csrf: "test",
        links: [],
        health: [],
        usage: { day: null, week: null },
        recoveryCount: 0,
        agenda: {
          asOf: now,
          until: now + 12 * 3600000,
          today: [],
          next: null,
          review: 0,
          firstReview: null,
        },
      },
    });
  });
  const attempts: { name: string; revision: number }[] = [];
  await page.route("**/admin/tools/*", (route) => {
    attempts.push({
      name: new URL(route.request().url()).pathname.split("/").pop()!,
      revision: route.request().postDataJSON().revision,
    });
    const data = route.request().postDataJSON();
    if (data.revision !== revision)
      return route.fulfill({ status: 409, json: { error: "stale_revision" } });
    if (data.profile) host.profile = data.profile;
    if (data.schedule) host.schedule = data.schedule;
    revision++;
    return route.fulfill({ json: { revision } });
  });
  await page.goto("/admin?tab=Profile");
  const nav = page.getByRole("navigation", { name: "Control Center sections" });
  const name = page.getByLabel("Public display name");
  await name.fill("Unsaved host");
  await nav.getByRole("button", { name: "Availability" }).click();
  await page.getByRole("button", { name: "Add date exception" }).click();
  revision = 2;
  host.profile.name = "Saved elsewhere";
  const refreshed = page.waitForResponse((r) =>
    r.url().endsWith("state?refresh=passive"),
  );
  await nav.getByRole("button", { name: "Overview", exact: true }).click();
  await refreshed;
  await nav.getByRole("button", { name: "Profile" }).click();
  await expect(name).toHaveValue("Unsaved host");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect.poll(() => attempts.length).toBe(1);
  await nav.getByRole("button", { name: "Availability" }).click();
  await expect(
    page.getByRole("button", { name: "Remove exception" }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "Save availability" }).click();
  await expect
    .poll(() => attempts)
    .toEqual([
      { name: "update_host_settings", revision: 1 },
      { name: "update_availability_policy", revision: 1 },
    ]);
  const reload = page.getByRole("button", { name: "Reload current revision" });
  rejectNextRead = true;
  await reload.click();
  await expect(
    page.getByText(/Could not reload the stale revision/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Remove exception" }),
  ).toHaveCount(1);
  await reload.click();
  await expect(reload).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Remove exception" }),
  ).toHaveCount(0);
  await nav.getByRole("button", { name: "Profile" }).click();
  await expect(name).toHaveValue("Unsaved host");
  await page.getByRole("button", { name: "Save profile" }).click();
  await reload.click();
  await expect(name).toHaveValue("Saved elsewhere");
  await name.fill("Updated host");
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect
    .poll(() => attempts.at(-1))
    .toEqual({ name: "update_host_settings", revision: 2 });
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  await expect(name).toHaveValue("Updated host");
});

test("overview distinguishes onboarding, provider cooldown and independent loss of access", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.profile.zone = "Europe/Rome";
  const now = Date.parse("2027-01-05T12:00Z");
  const google = {
    provider: "google",
    health: "verified",
    nextRetry: null as number | null,
    sources: [{ id: "dest", available: true, owner: true, health: "verified" }],
  };
  const health: (typeof google)[] = [];
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({
      json: {
        host,
        health,
        links: [],
        usage: { day: null, week: null },
        recoveryCount: 0,
        csrf: "test",
        revision: 1,
        agenda: {
          asOf: now,
          until: now + 11 * 3600000,
          today: [],
          next: null,
          review: 0,
          firstReview: null,
        },
      },
    }),
  );
  await page.goto("/admin");
  const setup = page.getByRole("region", { name: "Getting started" }),
    issues = page.getByRole("region", { name: "Needs your attention" });
  await expect(
    setup.getByRole("button", { name: "Connect Google Calendar" }),
  ).toBeVisible();
  health.push(google);
  await page.reload();
  await expect(
    setup.getByRole("button", { name: "Choose calendar" }),
  ).toBeVisible();
  await expect(issues).toHaveCount(0);
  host.calendars.destination = "dest";
  google.health = "unavailable";
  google.nextRetry = now + 120000;
  await page.reload();
  await expect(page.getByText(/provider permits another check/)).toContainText(
    "1:02 PM · Europe/Rome",
  );
  await expect(issues).toHaveCount(0);
  host.calendars.google = ["busy-source"];
  google.sources.push({
    id: "busy-source",
    owner: false,
    available: false,
    health: "unavailable",
  });
  await page.reload();
  await expect(
    issues.getByRole("button", { name: "Review calendar access" }),
  ).toBeVisible();
  await expect(page.getByText(/provider permits another check/)).toHaveCount(0);
  google.sources[1].available = true;
  google.sources[1].health = "verified";
  google.sources[0].owner = false;
  await page.reload();
  await expect(
    issues.getByRole("button", { name: "Review calendar access" }),
  ).toBeVisible();
  await expect(page.getByText(/provider permits another check/)).toHaveCount(0);
});

test("weekly hours copy replaces selected draft days and supports cancellation", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.schedule.weekly = [
    [
      [540, 720],
      [840, 1020],
    ],
    [[600, 660]],
    [],
    [],
    [],
    [],
    [],
  ];
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({
      json: {
        host,
        links: [],
        health: [],
        csrf: "test",
        usage: { day: null, week: null },
        agenda: {
          asOf: 1,
          until: 2,
          today: [],
          next: null,
          review: 0,
          firstReview: null,
        },
        upcoming: [],
        recoveryCount: 0,
        recovery: [],
        revision: 1,
      },
    }),
  );
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("/admin");
  await page
    .getByRole("combobox", { name: "Control Center section" })
    .selectOption("Availability");
  const copy = page.getByRole("button", { name: "Copy hours for Monday" });
  await copy.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Copy hours from Monday" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Apply", exact: true }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Weekdays", exact: true }).click();
  await expect(dialog.getByLabel("Tuesday", { exact: false })).toBeChecked();
  await expect(page.locator("html")).toHaveJSProperty("scrollWidth", 320);
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(copy).toBeFocused();
  await expect(
    page.getByLabel("Window start, Tuesday, interval 1"),
  ).toHaveValue("09:00");
  await expect(
    page.getByLabel("Window start, Tuesday, interval 2"),
  ).toHaveValue("14:00");
  await expect(
    page.getByLabel("Window start, Saturday, interval 1"),
  ).toHaveCount(0);
  await page.getByLabel("Window start, Tuesday, interval 1").fill("10:00");
  await expect(page.getByLabel("Window start, Monday, interval 1")).toHaveValue(
    "09:00",
  );
  await copy.click();
  await dialog.getByRole("button", { name: "All days", exact: true }).click();
  await dialog
    .getByRole("button", { name: "Clear selection", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "Apply", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(copy).toBeFocused();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(
    page.getByLabel("Window start, Tuesday, interval 1"),
  ).toHaveValue("10:00");
  await expect(
    page.getByLabel("Window start, Tuesday, interval 2"),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Copy hours for Wednesday" }).click();
  const closedDialog = page.getByRole("dialog", {
    name: "Copy hours from Wednesday",
  });
  await expect(closedDialog.getByText("Closed", { exact: true })).toBeVisible();
  await closedDialog.getByRole("button", { name: "All days" }).click();
  await closedDialog
    .getByRole("button", { name: "Apply", exact: true })
    .click();
  await expect(page.getByLabel("Window start, Monday, interval 1")).toHaveCount(
    0,
  );
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByLabel("Window start, Monday, interval 1")).toHaveValue(
    "09:00",
  );
});

test("weekly copies persist through host and link editors", async ({
  page,
}) => {
  const { host } = emptyConfig();
  host.schedule.weekly = [[[540, 720]], [], [], [], [], [], []];
  const config = defaultLink();
  config.text.en.title = "Example";
  let stale = false;
  const state = {
    host,
    links: [{ id: "sample", key: "example", config }],
    health: [],
    csrf: "test",
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
    revision: 1,
  };
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route(
    "**/api/v1/admin/tools/update_availability_policy",
    async (route) => {
      const body = route.request().postDataJSON();
      expect(body.revision).toBe(state.revision);
      if (stale)
        return route.fulfill({
          status: 409,
          json: { error: "stale_revision" },
        });
      state.host.schedule = body.schedule;
      state.revision++;
      await route.fulfill({ json: { revision: state.revision } });
    },
  );
  await page.route(
    "**/api/v1/admin/tools/update_booking_link",
    async (route) => {
      const body = route.request().postDataJSON();
      expect(body.revision).toBe(state.revision);
      state.links[0].config = body.patch;
      state.revision++;
      await route.fulfill({ json: { revision: state.revision } });
    },
  );
  await page.goto("/admin");
  await page.getByRole("button", { name: "Availability", exact: true }).click();
  await page.getByRole("button", { name: "Copy hours for Monday" }).click();
  let dialog = page.getByRole("dialog", { name: "Copy hours from Monday" });
  await dialog.getByLabel("Tuesday", { exact: false }).check();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Copied hours to Tuesday" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Copy hours for Monday" }).click();
  await expect(page.getByText("Copied hours to Tuesday.")).toHaveCount(0);
  await dialog.getByLabel("Tuesday", { exact: false }).check();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByText("Copied hours to Tuesday.")).toBeVisible();
  await page.getByRole("button", { name: "Save availability" }).click();
  await expect.poll(() => state.revision).toBe(2);
  await page.reload();
  await page.getByRole("button", { name: "Availability", exact: true }).click();
  await expect(
    page.getByLabel("Window start, Tuesday, interval 1"),
  ).toHaveValue("09:00");
  stale = true;
  await page.getByRole("button", { name: "Copy hours for Monday" }).click();
  dialog = page.getByRole("dialog", { name: "Copy hours from Monday" });
  await dialog.getByLabel("Wednesday", { exact: false }).check();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Save availability" }).click();
  await expect(
    page.getByText("stale revision", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByLabel("Window start, Wednesday, interval 1"),
  ).toHaveValue("09:00");
  await page.getByRole("button", { name: "Discard changes" }).click();
  await page.getByRole("button", { name: "Links", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Scheduling", exact: true }).click();
  await expect(page.getByLabel("Inherit host hours")).toBeChecked();
  await expect(
    page.getByRole("button", { name: "Copy hours for Monday" }),
  ).toHaveCount(0);
  await page.getByLabel("Inherit host hours").uncheck();
  await page.getByRole("button", { name: "Add window for Monday" }).click();
  await page.getByRole("button", { name: "Copy hours for Monday" }).click();
  dialog = page.getByRole("dialog", { name: "Copy hours from Monday" });
  await dialog.getByLabel("Friday", { exact: false }).check();
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Save invitation" }).click();
  await expect.poll(() => state.revision).toBe(3);
  expect(state.host.schedule.weekly[4]).toEqual([]);
  await page.reload();
  await page.getByRole("button", { name: "Links", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("button", { name: "Scheduling", exact: true }).click();
  await expect(page.getByLabel("Window start, Friday, interval 1")).toHaveValue(
    "09:00",
  );
});

test("owner configures localized calendar event titles independently of invitation copy", async ({
  page,
}) => {
  const { host } = emptyConfig();
  const config = defaultLink();
  const state = {
    host,
    links: [{ id: "sample", key: "example", config }],
    health: [],
    csrf: "test",
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
    revision: 1,
  };
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.route(
    "**/api/v1/admin/tools/update_booking_link",
    async (route) => {
      state.links[0].config = route.request().postDataJSON().patch;
      state.revision++;
      await route.fulfill({ json: { revision: state.revision } });
    },
  );
  await page.goto("/admin");
  await page.getByRole("button", { name: "Links", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const title = page.getByLabel("Calendar event title");
  await title.fill("Call {{guest.name}} with {{host.name}}");
  await expect(
    page.getByText("Preview: Call Sample Guest with Sample Host"),
  ).toBeVisible();
  await page.getByLabel("Content language").selectOption("it");
  await expect(
    page.getByText("Preview: Call Sample Guest with Sample Host"),
  ).toBeVisible();
  await title.fill("Incontro {{guest.name}}");
  await page.getByRole("button", { name: "Save invitation" }).click();
  await expect.poll(() => state.revision).toBe(2);
  expect(state.links[0].config.eventTitle).toEqual({
    en: "Call {{guest.name}} with {{host.name}}",
    it: "Incontro {{guest.name}}",
  });
  expect(state.links[0].config.text.en.title).toBe("Meeting");
  await page.reload();
  await page.getByRole("button", { name: "Links", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.getByLabel("Calendar event title")).toHaveValue(
    "Call {{guest.name}} with {{host.name}}",
  );
  await page.getByLabel("Calendar event title").fill("Bad {{guest.email}}");
  await page.getByRole("button", { name: "Save invitation" }).click();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "Check the invitation settings" }),
  ).toContainText("Use only");
  expect(state.revision).toBe(2);
  await page.getByLabel("Calendar event title").fill("");
  await page.getByLabel("Content language").selectOption("it");
  await page.getByLabel("Calendar event title").fill("");
  await page.getByRole("button", { name: "Save invitation" }).click();
  await expect.poll(() => state.revision).toBe(3);
  expect(state.links[0].config.eventTitle).toEqual({ en: "", it: "" });
});

test("installed release links and private notes follow the reported version", async ({
  page,
}) => {
  let version: string | null = "0.4.0";
  let artifact = {
    version: "0.4.0",
    excerpt: "A public improvement.",
    truncated: false,
  };
  await page.route("**/api/v1/version", (route) =>
    route.fulfill({
      json: { version, commit: "hidden", deployment: "hidden" },
    }),
  );
  await page.route("**/release-notes.json", (route) =>
    route.fulfill({ json: artifact }),
  );
  await page.goto("/");
  await expect(page.getByRole("link", { name: "v0.4.0" })).toHaveAttribute(
    "href",
    "https://github.com/carlocaprini/overlap/releases/tag/v0.4.0",
  );
  await expect(
    page.getByRole("link", { name: "Changelog", exact: true }),
  ).toBeVisible();
  await page.goto("/it/");
  await expect(
    page.getByRole("link", { name: "Novità", exact: true }),
  ).toBeVisible();
  await page.goto("/guides/install/");
  await expect(page.getByRole("link", { name: "v0.4.0" })).toBeVisible();
  const { host } = emptyConfig();
  const state = {
    host,
    links: [],
    health: [],
    csrf: "test",
    usage: { day: null, week: null },
    agenda: {
      asOf: 1,
      until: 2,
      today: [],
      next: null,
      review: 0,
      firstReview: null,
    },
    upcoming: [],
    recoveryCount: 0,
    recovery: [],
    revision: 1,
  };
  await page.route("**/api/v1/admin/state*", (route) =>
    route.fulfill({ json: state }),
  );
  await page.goto("/admin");
  await expect(
    page.getByRole("heading", { name: "What's new in v0.4.0" }),
  ).toBeVisible();
  await expect(page.getByText("A public improvement.")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 840 });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expect(page.locator(".release-notes")).toBeVisible();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
    expect(
      (await new AxeBuilder({ page }).include(".release-notes").analyze())
        .violations,
    ).toEqual([]);
  }
  await page.getByRole("link", { name: "Read release notes" }).focus();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Dismiss" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "What's new in v0.4.0" }),
  ).toHaveCount(0);
  version = "0.5.0";
  artifact = { version: "0.4.0", excerpt: "Wrong release.", truncated: false };
  await page.reload();
  await expect(page.getByRole("link", { name: "v0.5.0" })).toBeVisible();
  await expect(page.getByText("Wrong release.")).toHaveCount(0);
  artifact = {
    version: "0.5.0",
    excerpt: "<script>unsafe</script> New release.",
    truncated: true,
  };
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "What's new in v0.5.0" }),
  ).toBeVisible();
  await expect(
    page.getByText("<script>unsafe</script> New release.…"),
  ).toBeVisible();
  await expect(page.locator(".release-notes script")).toHaveCount(0);
  version = "invalid";
  await page.goto("/");
  await expect(page.getByRole("link", { name: /^v\d/ })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Changelog", exact: true }),
  ).toBeVisible();
});
