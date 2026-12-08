'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const process = require('node:process');
const { Buffer } = require('node:buffer');

const Bree = require(path.resolve(__dirname, '..', 'src'));

const repoRoot = path.resolve(__dirname, '..');
const jobFile = path.join(repoRoot, 'test', 'jobs', 'basic.js');
const jobCount = Number(process.env.RELOAD_JOBS || 600);
const rounds = Number(process.env.RELOAD_ROUNDS || 11);
const timeLimitMs = Number(process.env.RELOAD_TIME_LIMIT_MS || 300);
const reportPath = process.env.REPORT_FILE
  ? path.resolve(process.env.REPORT_FILE)
  : path.join(repoRoot, 'artifacts', 'reload-load-report.json');

function createJobs(count) {
  return Array.from({ length: count }, (_, index) => {
    const job = {
      name: `reload-${String(index).padStart(4, '0')}`,
      path: jobFile,
      cron: index % 2 === 0 ? '*/5 * * * *' : '0 */15 * * *',
      worker: {
        workerData: { index, batch: 'reload-load' }
      }
    };
    if (index % 17 === 0) job.timezone = 'Asia/Shanghai';
    return job;
  });
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function percentile(values, ratio) {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.ceil(sorted.length * ratio) - 1
  );
  return sorted[index];
}

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function gc() {
  if (typeof global.gc === 'function') global.gc();
}

async function measureTiming() {
  const bree = new Bree({ root: false, jobs: [], logger: false });
  await bree.init();
  await bree.reload(createJobs(jobCount));

  const samples = [];
  let lastPayload;
  let lastJobs;
  for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
    lastPayload = createJobs(jobCount);
    const started = performance.now();
    // Sequential samples measure one complete reload at a time.
    // eslint-disable-next-line no-await-in-loop
    lastJobs = await bree.reload(lastPayload);
    samples.push(performance.now() - started);
  }

  return {
    samples: samples.map((value) => round(value, 3)),
    medianMs: round(median(samples)),
    p95Ms: round(percentile(samples, 0.95)),
    maxMs: round(Math.max(...samples)),
    lastPayload,
    lastJobs
  };
}

async function runMemoryProbe() {
  gc();
  const heapAtStart = process.memoryUsage().heapUsed;
  const jobs = createJobs(jobCount);
  const rawListJsonBytes = Buffer.byteLength(JSON.stringify(jobs));
  gc();
  const heapAfterRawJobs = process.memoryUsage().heapUsed;

  const bree = new Bree({ root: false, jobs: [], logger: false });
  await bree.init();
  gc();
  const heapAfterSchedulerInit = process.memoryUsage().heapUsed;

  const normalizedJobs = await bree.reload(jobs);
  gc();
  gc();
  const memoryUsage = process.memoryUsage();

  const isolated =
    normalizedJobs.length === jobCount &&
    normalizedJobs[0] !== jobs[0] &&
    normalizedJobs[0].worker === jobs[0].worker &&
    jobs[0].cron === '*/5 * * * *' &&
    jobs[0].interval === undefined;

  return {
    jobCount,
    rawListJsonBytes,
    rawListJsonKiB: round(rawListJsonBytes / 1024, 1),
    heapAfterRawJobsBytes: heapAfterRawJobs - heapAtStart,
    heapAfterSchedulerInitBytes: heapAfterSchedulerInit - heapAfterRawJobs,
    reloadHeapDeltaBytes: memoryUsage.heapUsed - heapAfterSchedulerInit,
    reloadHeapDeltaMiB: round(
      (memoryUsage.heapUsed - heapAfterSchedulerInit) / 1024 / 1024,
      3
    ),
    rssBytes: memoryUsage.rss,
    rssMiB: round(memoryUsage.rss / 1024 / 1024, 1),
    shallowTopLevelCopies: jobCount,
    nestedObjectsShared: true,
    isolated
  };
}

function spawnMemoryProbe() {
  const child = spawnSync(
    process.execPath,
    ['--expose-gc', __filename, '--memory-probe'],
    {
      cwd: repoRoot,
      env: process.env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  );
  if (child.status !== 0) {
    throw new Error(`memory probe failed: ${child.stderr || child.stdout}`);
  }

  return JSON.parse(child.stdout.trim().split('\n').pop());
}

function printGate(passed, name, detail) {
  console.log(`${passed ? '[PASS]' : '[FAIL]'} ${name}: ${detail}`);
  return { name, passed, detail };
}

async function main() {
  if (process.argv[2] === '--memory-probe') {
    process.stdout.write(`${JSON.stringify(await runMemoryProbe())}\n`);
    return;
  }

  console.log('== Bree reload load test ==');
  console.log(`jobs=${jobCount} rounds=${rounds} timeLimit=${timeLimitMs}ms`);

  const timing = await measureTiming();
  const memory = spawnMemoryProbe();
  const sourceIsolated =
    timing.lastJobs[0] !== timing.lastPayload[0] &&
    timing.lastPayload[0].cron === '*/5 * * * *' &&
    timing.lastPayload[0].interval === undefined;

  console.log('\n-- Reload timing --');
  console.log(`  samples ms: ${timing.samples.join(', ')}`);
  console.log(
    `  median=${timing.medianMs}ms p95=${timing.p95Ms}ms max=${timing.maxMs}ms`
  );

  console.log("\n-- Resident memory probe (separate GC'd process) --");
  console.log(
    `  raw JSON list=${memory.rawListJsonKiB} KiB; reload heap delta=${memory.reloadHeapDeltaMiB} MiB; RSS=${memory.rssMiB} MiB`
  );
  console.log(
    '  isolation strategy: one shallow top-level copy per job; nested config objects shared read-only'
  );

  const gates = [
    printGate(
      timing.medianMs <= timeLimitMs,
      `median reload <= ${timeLimitMs}ms`,
      `${timing.medianMs}ms`
    ),
    printGate(
      timing.p95Ms <= timeLimitMs,
      `p95 reload <= ${timeLimitMs}ms`,
      `${timing.p95Ms}ms`
    ),
    printGate(
      timing.maxMs <= timeLimitMs,
      `slowest measured reload <= ${timeLimitMs}ms`,
      `${timing.maxMs}ms`
    ),
    printGate(
      timing.lastJobs.length === jobCount,
      'all 600 jobs normalized without holes',
      `${timing.lastJobs.length} jobs`
    ),
    printGate(
      sourceIsolated,
      'caller list objects remain isolated',
      'source cron remains string and no interval is written'
    ),
    printGate(
      memory.isolated,
      'memory probe verifies object isolation',
      `normalized[0] !== source[0]; nested worker reference shared=${memory.nestedObjectsShared}`
    )
  ];

  const report = {
    generatedAt: new Date().toISOString(),
    config: { jobCount, rounds, timeLimitMs },
    timing,
    memory,
    gates
  };

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nReport written to ${path.relative(repoRoot, reportPath)}`);

  const failed = gates.filter((gate) => !gate.passed);
  console.log(
    `\n== ${
      failed.length === 0
        ? 'ALL RELOAD GATES PASSED'
        : `${failed.length} RELOAD GATE(S) FAILED`
    } ==`
  );
  if (failed.length > 0) {
    for (const failure of failed)
      console.log(`  failed: ${failure.name} (${failure.detail})`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
