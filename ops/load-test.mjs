// Zero-dependency Node.js load probe for staging / local readiness benchmarks.
// Usage: node ops/load-test.mjs [--base http://localhost:4100] [--concurrency 15] [--requests 150]

const args = process.argv.slice(2);
function getArg(name, fallback) {
  const idx = args.indexOf(name);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const base = getArg("--base", process.env.LOAD_BASE_URL || "http://localhost:4100");
const concurrency = Number(getArg("--concurrency", "15"));
const totalRequests = Number(getArg("--requests", "150"));
const endpoints = [
  "/ready",
  "/api/v1/public/courses",
  "/api/v1/public/centers",
];

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

async function run() {
  const results = {};
  for (const ep of endpoints) {
    const url = `${base}${ep}`;
    const latencies = [];
    let errors = 0;
    let next = 0;
    const started = performance.now();

    async function worker() {
      while (true) {
        const i = next++;
        if (i >= totalRequests) break;
        const t0 = performance.now();
        try {
          const res = await fetch(url);
          await res.text();
          if (!res.ok) errors++;
          latencies.push(performance.now() - t0);
        } catch {
          errors++;
          latencies.push(performance.now() - t0);
        }
      }
    }

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    const elapsedSec = (performance.now() - started) / 1000;
    latencies.sort((a, b) => a - b);

    results[ep] = {
      requests: totalRequests,
      concurrency,
      errors,
      errorRatePct: Number(((errors / totalRequests) * 100).toFixed(2)),
      rps: Number((totalRequests / elapsedSec).toFixed(1)),
      p50Ms: Number(percentile(latencies, 50).toFixed(1)),
      p95Ms: Number(percentile(latencies, 95).toFixed(1)),
      p99Ms: Number(percentile(latencies, 99).toFixed(1)),
    };
  }

  console.log(JSON.stringify({ base, timestamp: new Date().toISOString(), results }, null, 2));
  const anyFailure = Object.values(results).some((r) => r.errorRatePct >= 1);
  if (anyFailure) process.exit(1);
}

run().catch((err) => {
  console.error("Load test failed:", err);
  process.exit(1);
});

