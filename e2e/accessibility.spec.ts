import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const ROUTES = ["/", "/courses", "/centers", "/login", "/inquire", "/verify"];

test.describe("Accessibility & Concept E Layout Audit", () => {
  for (const route of ROUTES) {
    test(`${route}: zero critical axe violations, no mobile overflow, visible focus`, async ({ page }) => {
      await page.goto(route);
      await page.waitForLoadState("networkidle");

      // Check zero horizontal overflow (critical at 375px mobile viewport)
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1
      );
      expect(overflow, `Horizontal overflow detected on ${route}`).toBe(false);

      // Keyboard Tab focus check
      await page.keyboard.press("Tab");
      const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? "BODY");
      expect(activeTag).not.toBe("BODY");

      // Automated axe WCAG 2.1 AA scan
      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa"])
        .analyze();
      const criticalOrSerious = results.violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious"
      );
      expect(
        criticalOrSerious,
        `Axe violations on ${route}: ${criticalOrSerious.map((v) => v.id).join(", ")}`
      ).toHaveLength(0);
    });
  }
});

