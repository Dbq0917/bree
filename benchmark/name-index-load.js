'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const process = require('node:process');

const repoRoot = path.resolve(__dirname, '..');
const targetModule = process.env.BREE_MODULE
  ? path.resolve(process.env.BREE_MODULE)
  : path.join(repoRoot, 'src');
const Bree = require(targetModule);

const jobCount = Number(process.env.NAME_INDEX_JOBS || 2000);
const rounds = Number(process.env.NAME_INDEX_ROUNDS || 7);
const timeLimitMs = Number(process.env.NAME_INDEX_TIME_LIMIT_MS || 60);
const memoryRatioLimit = Number(
  process.env.NAME_INDEX_MEMORY_RATIO_LIMIT || 1.5
);
const reportPath = process.env.REPORT_FILE
  ? path.resolve(process.env.REPORT_FILE)
  : path.join(repoRoot, 'artifacts', 'name-index-load-report.json');
const baselineModule = process.env.BASELINE_BREE_MODULE
  ? path.resolve(process.env.BASELINE_BREE_MODULE)
  : '';
const jobFile = path.join(repoRoot, 'test', 'jobs', 'basic.js');

function createJobs(count, prefix) {
  return Array.from({ length: count }, (_, index) => {
    const suffix = String(index).padStart(4, '0');
    const job = {
      name: `${prefix}-${suffix}`,
      path: jobFile
    };

    if (index % 4 === 0) job.cron = '*/5 * * * *';
    else if (index % 4 === 1) job.cron = '0 */15 * * *';
    else if (index % 4 === 2) job.cron = '0 0 * * *';
    else job.cron = '30 3 * * *';

    return job;
  });
}

function median(values) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function gc() {
  if (typeof global.gc === 'function') global.gc();
}

async function measureTiming() {
  const initSamples = [];
  const addSamples = [];
  const lookupSamples = [];
  let lastBree;

  for (let roundIndex = 0; roundIndex < rounds; roundIndex += 1) {
    gc();
    const bootJobs = createJobs(jobCount, 'boot');
    const bree = new Bree({ root: false, logger: false, jobs: bootJobs });

    let started = performance.now();
    // Sequential rounds measure one complete startup at a time.
    // eslint-disable-next-line no-await-in-loop
    await bree.init();
    initSamples.push(performance.now() - started);

    const extraJobs = createJobs(jobCount, 'extra');
    started = performance.now();
    // eslint-disable-next-line no-await-in-loop
    const addedJobs = await bree.add(extraJobs);
    addSamples.push(performance.now() - started);

    if (bree.jobIndex) {
      started = performance.now();
      for (let index = 0; index < jobCount; index += 1) {
        const name = `boot-${String(index).padStart(4, '0')}`;
        const indexedJob = bree.jobIndex.get(name);
        if (!indexedJob || indexedJob.name !== name) {
          throw new Error(`Name index missed ${name}`);
        }
      }

      lookupSamples.push(performance.now() - started);
    }

    lastBree = bree;

    if (addedJobs.length !== jobCount) {
      throw new Error(
        `Expected ${jobCount} added jobs, got ${addedJobs.length}`
      );
    }
  }

  return {
    targetModule,
    jobCount,
    rounds,
    initMs: {
      samples: initSamples.map((value) => round(value)),
      first: round(initSamples[0]),
      median: round(median(initSamples)),
      max: round(Math.max(...initSamples))
    },
    addMs: {
      samples: addSamples.map((value) => round(value)),
      first: round(addSamples[0]),
      median: round(median(addSamples)),
      max: round(Math.max(...addSamples))
    },
    lookup2000Ms: {
      samples: lookupSamples.map((value) => round(value)),
      median: lookupSamples.length > 0 ? round(median(lookupSamples)) : null,
      max: lookupSamples.length > 0 ? round(Math.max(...lookupSamples)) : null
    },
    finalJobCount: lastBree ? lastBree.config.jobs.length : 0,
    indexSize: lastBree && lastBree.jobIndex ? lastBree.jobIndex.size : null
  };
}

async function runMemoryProbe(modulePath) {
  if (process.argv[2] === '--memory-probe') {
    const probeModule = modulePath || targetModule;
    const ProbeBree = require(probeModule);

    gc();
    const heapBeforeJobs = process.memoryUsage().heapUsed;
    const bootJobs = createJobs(jobCount, 'boot');
    gc();
    const heapAfterRawJobs = process.memoryUsage().heapUsed;

    const bree = new ProbeBree({ root: false, logger: false, jobs: bootJobs });
    gc();
    const heapAfterConstructor = process.memoryUsage().heapUsed;

    await bree.init();
    gc();
    gc();
    const heapAfterInit = process.memoryUsage().heapUsed;

    const extraJobs = createJobs(jobCount, 'extra');
    await bree.add(extraJobs);
    gc();
    gc();
    const heapAfterAdd = process.memoryUsage().heapUsed;

    const memory = process.memoryUsage();
    process.stdout.write(
      `${JSON.stringify({
        modulePath: probeModule,
        jobCount,
        heapBeforeJobsBytes: heapBeforeJobs,
        heapAfterRawJobsBytes: heapAfterRawJobs,
        heapAfterConstructorBytes: heapAfterConstructor,
        heapAfterInitBytes: heapAfterInit,
        heapAfterAddBytes: heapAfterAdd,
        heapAfterInitMiB: round(heapAfterInit / 1024 / 1024, 3),
        heapAfterAddMiB: round(heapAfterAdd / 1024 / 1024, 3),
        rssMiB: round(memory.rss / 1024 / 1024, 3),
        indexSize: bree.jobIndex ? bree.jobIndex.size : null,
        indexPositionCount: bree.jobIndex
          ? [...bree.jobIndex.byName.values()].reduce(
              (total, indices) => total + indices.length,
              0
            )
          : null
      })}\n`
    );
    return;
  }

  const child = spawnSync(
    process.execPath,
    ['--expose-gc', __filename, '--memory-probe'],
    {
      cwd: repoRoot,
      env: { ...process.env, BREE_MODULE: modulePath },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024
    }
  );

  if (child.status !== 0) {
    throw new Error(
      `Memory probe failed for ${modulePath}: ${child.stderr || child.stdout}`
    );
  }

  return JSON.parse(child.stdout.trim().split('\n').pop());
}

function printGate(passed, name, detail) {
  console.log(`${passed ? '[PASS]' : '[FAIL]'} ${name}: ${detail}`);
  return { name, passed, detail };
}

async function main() {
  if (process.argv[2] === '--memory-probe') {
    await runMemoryProbe(targetModule);
    return;
  }

  console.log('== Bree name-index load test ==');
  console.log(
    `jobs=${jobCount} per phase rounds=${rounds} timeLimit=${timeLimitMs}ms`
  );

  const timing = await measureTiming();
  const memory = await runMemoryProbe(targetModule);
  let baselineMemory = null;

  if (baselineModule) {
    baselineMemory = await runMemoryProbe(baselineModule);
  }

  console.log('\n-- Timing --');
  console.log(`  init samples ms: ${timing.initMs.samples.join(', ')}`);
  console.log(
    `  init first=${timing.initMs.first} median=${timing.initMs.median} max=${timing.initMs.max}`
  );
  console.log(`  add samples ms: ${timing.addMs.samples.join(', ')}`);
  console.log(
    `  add first=${timing.addMs.first} median=${timing.addMs.median} max=${timing.addMs.max}`
  );
  if (timing.lookup2000Ms.median !== null) {
    console.log(
      `  lookup ${jobCount} names median=${timing.lookup2000Ms.median}ms max=${timing.lookup2000Ms.max}ms`
    );
  }

  console.log('\n-- Resident memory (GC probe) --');
  console.log(
    `  current init=${memory.heapAfterInitMiB} MiB add=${memory.heapAfterAddMiB} MiB rss=${memory.rssMiB} MiB`
  );
  if (baselineMemory) {
    const initRatio =
      memory.heapAfterInitBytes / baselineMemory.heapAfterInitBytes;
    const addRatio =
      memory.heapAfterAddBytes / baselineMemory.heapAfterAddBytes;
    console.log(
      `  baseline init=${baselineMemory.heapAfterInitMiB} MiB add=${baselineMemory.heapAfterAddMiB} MiB`
    );
    console.log(
      `  heap ratio init=${round(initRatio, 3)} add=${round(
        addRatio,
        3
      )} (limit ${memoryRatioLimit})`
    );
    memory.ratios = {
      init: round(initRatio, 4),
      add: round(addRatio, 4),
      limit: memoryRatioLimit
    };
  }

  const gates = [
    printGate(
      timing.initMs.median <= timeLimitMs,
      `median startup init <= ${timeLimitMs}ms`,
      `${timing.initMs.median}ms`
    ),
    printGate(
      timing.initMs.max <= timeLimitMs,
      `slowest startup init <= ${timeLimitMs}ms`,
      `${timing.initMs.max}ms`
    ),
    printGate(
      timing.addMs.median <= timeLimitMs,
      `median dynamic add <= ${timeLimitMs}ms`,
      `${timing.addMs.median}ms`
    ),
    printGate(
      timing.addMs.max <= timeLimitMs,
      `slowest dynamic add <= ${timeLimitMs}ms`,
      `${timing.addMs.max}ms`
    ),
    printGate(
      timing.finalJobCount === jobCount * 2,
      'all boot and added jobs retained in order',
      `${timing.finalJobCount} jobs`
    ),
    printGate(
      timing.indexSize === jobCount * 2,
      'name index contains every unique name',
      `${timing.indexSize} names`
    )
  ];

  if (timing.lookup2000Ms.median !== null) {
    gates.push(
      printGate(
        timing.lookup2000Ms.median <= 20,
        `2000 direct name lookups <= 20ms`,
        `${timing.lookup2000Ms.median}ms`
      )
    );
  }

  if (baselineMemory && memory.ratios) {
    gates.push(
      printGate(
        memory.ratios.init <= memoryRatioLimit,
        `2000-job init heap ratio <= ${memoryRatioLimit}`,
        `${memory.ratios.init}`
      ),
      printGate(
        memory.ratios.add <= memoryRatioLimit,
        `4000-job stable heap ratio <= ${memoryRatioLimit}`,
        `${memory.ratios.add}`
      )
    );
  }

  const report = {
    generatedAt: new Date().toISOString(),
    config: { jobCount, rounds, timeLimitMs, memoryRatioLimit, baselineModule },
    timing,
    memory,
    baselineMemory,
    gates
  };

  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nReport written to ${path.relative(repoRoot, reportPath)}`);

  const failed = gates.filter((gate) => !gate.passed);
  console.log(
    `\n== ${
      failed.length === 0
        ? 'ALL NAME-INDEX GATES PASSED'
        : `${failed.length} NAME-INDEX GATE(S) FAILED`
    } ==`
  );
  for (const failure of failed) {
    console.log(`  failed: ${failure.name} (${failure.detail})`);
  }

  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
