// Zero-dependency static Concept E & accessibility token verification.
import fs from "node:fs";
import path from "node:path";

const cssPath = path.resolve("apps/web/src/components/portal/portal.module.css");
const css = fs.readFileSync(cssPath, "utf8");

const checks = [
  { name: "Concept E ivory token (#faf8f2)", pass: /#faf8f2/i.test(css) },
  { name: "Concept E navy token (#061c42)", pass: /#061c42/i.test(css) },
  { name: "Concept E emerald token (#00604d)", pass: /#00604d/i.test(css) },
  { name: "Concept E saffron token (#ffb518)", pass: /#ffb518/i.test(css) },
  { name: "Focus-visible outline rule", pass: /:focus-visible\s*\{[^}]*outline:/s.test(css) },
  {
    name: "44px minimum touch target on buttons/inputs/nav",
    pass: (css.match(/min-height:\s*44px/g) ?? []).length >= 5,
  },
  { name: "Mobile bottom bar breakpoint (<=767px)", pass: /@media\s*\(max-width:\s*767px\)/.test(css) },
];

let failed = 0;
for (const c of checks) {
  console.log(`${c.pass ? "PASS" : "FAIL"} · ${c.name}`);
  if (!c.pass) failed++;
}

if (failed > 0) process.exit(1);

