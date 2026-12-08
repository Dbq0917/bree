const path = require('node:path');
const test = require('ava');
const FakeTimers = require('@sinonjs/fake-timers');
const later = require('@breejs/later');
const Bree = require('../src');

const jobPath = path.join(__dirname, 'jobs', 'basic.js');

const logger = {
  info() {},
  warn() {},
  error() {}
};

const noop = () => {};

const cronExpression = '30 3 * * *';
const secondsCronExpression = '0 30 3 * * *';
const fixedNow = new Date(2026, 11, 9, 2, 0, 0);
const expectedDelayMs = 5_400_000;

const nextRun = (schedule, now) => {
  const result = schedule.next(2, now);
  return Array.isArray(result) ? result[0] : result;
};

const createCronJobs = (count = 1) =>
  Array.from({ length: count }, (_, index) => ({
    name: `reload-cron-${index}`,
    path: jobPath,
    cron: '*/5 * * * *'
  }));

test('reload isolates caller definitions and can reuse one list in another instance', async (t) => {
  const definitions = createCronJobs(1);

  const first = new Bree({ root: false, jobs: definitions, logger });
  const firstJobs = await first.init();

  t.not(firstJobs[0], definitions[0]);
  t.deepEqual(Object.keys(definitions[0]).sort(), ['cron', 'name', 'path']);
  t.is(definitions[0].cron, '*/5 * * * *');
  t.is(definitions[0].interval, undefined);
  t.is(definitions[0].timezone, undefined);
  t.truthy(firstJobs[0].interval.schedules);
  t.is(firstJobs[0].cron, undefined);

  const second = new Bree({ root: false, jobs: definitions, logger });
  const secondJobs = await second.reload(definitions);

  t.not(secondJobs[0], definitions[0]);
  t.not(secondJobs[0], firstJobs[0]);
  t.is(secondJobs[0].name, 'reload-cron-0');
  t.truthy(secondJobs[0].interval.schedules);

  firstJobs[0].name = 'mutated-by-scheduler';
  t.is(definitions[0].name, 'reload-cron-0');
});

test('repeated reloads of the same raw list stay valid and idempotent', async (t) => {
  const definitions = createCronJobs(3);
  const bree = new Bree({ root: false, jobs: definitions, logger });

  await bree.init();
  await t.notThrowsAsync(() => bree.reload(definitions));
  await t.notThrowsAsync(() => bree.reload());

  t.is(bree.config.jobs.length, 3);
  for (const job of bree.config.jobs) {
    t.is(job.cron, undefined);
    t.truthy(job.interval.schedules);
  }

  t.deepEqual(
    definitions.map((job) => job.name),
    ['reload-cron-0', 'reload-cron-1', 'reload-cron-2']
  );
});

test('failed reload keeps the active list and reports the offending field and value', async (t) => {
  const activeJobs = [{ name: 'good', path: jobPath }];
  const bree = new Bree({ root: false, jobs: activeJobs, logger });
  await bree.init();
  const activeSnapshot = bree.config.jobs;

  const badJobs = [
    { name: 'good-next', path: jobPath },
    { name: 'bad', cron: '* * * * *', interval: 60 }
  ];

  const error = await t.throwsAsync(() => bree.reload(badJobs));
  t.regex(error.message, /field "cron"="(?:\* ){4}\*"/);
  t.regex(error.message, /field "interval"=60/);
  t.regex(error.message, /cannot have both interval and cron/);
  t.is(bree.config.jobs, activeSnapshot);
  t.is(bree.config.jobs.length, 1);
  t.is(bree.config.jobs[0].name, 'good');

  const retryError = await t.throwsAsync(() => bree.reload(badJobs));
  t.regex(retryError.message, /field "cron"="(?:\* ){4}\*"/);
  t.is(bree.config.jobs, activeSnapshot);
});

test('a corrupted list slot reports the missing name instead of becoming a hole', async (t) => {
  const jobs = [{ name: 'good', path: jobPath }, undefined];
  const bree = new Bree({ root: false, jobs, logger });

  const error = await t.throwsAsync(() => bree.init());
  t.regex(
    error.message,
    /Job #2 is missing a name for field "name" \(received undefined\); the job slot is empty/
  );
  t.is(bree.config.jobs.length, 2);

  const retryError = await t.throwsAsync(() => bree.init());
  t.regex(retryError.message, /Job #2 is missing a name/);
});

test('invalid interval reports the actual interval field and value', async (t) => {
  const bree = new Bree({ root: false, jobs: [], logger });
  await bree.init();

  const error = await t.throwsAsync(() =>
    bree.reload([{ name: 'invalid-interval', path: jobPath, interval: -1 }])
  );
  t.regex(error.message, /invalid interval of -1 for field "interval"/);
  t.is(bree.config.jobs.length, 0);
});

test('invalid global hasSeconds reports the field and received value', (t) => {
  const error = t.throws(
    () => new Bree({ root: false, hasSeconds: 'yes', logger }),
    { instanceOf: TypeError }
  );
  t.regex(
    error.message,
    /Invalid "hasSeconds" configuration value "yes" for field "hasSeconds"/
  );
});

test('invalid global interval reports the field and received value', async (t) => {
  const bree = new Bree({ root: false, interval: -1, jobs: [], logger });
  const error = await t.throwsAsync(bree.init());
  t.regex(
    error.message,
    /Invalid "interval" configuration value -1 for field "interval"/
  );
});

test('job-level and global hasSeconds resolve to the same schedule', async (t) => {
  const globalSeconds = new Bree({
    root: false,
    logger,
    hasSeconds: true,
    jobs: [{ name: 'global-seconds', path: noop, cron: secondsCronExpression }]
  });
  const globalJobs = await globalSeconds.init();

  const jobSeconds = new Bree({
    root: false,
    logger,
    hasSeconds: false,
    jobs: [
      {
        name: 'job-seconds',
        path: noop,
        cron: secondsCronExpression,
        hasSeconds: true
      }
    ]
  });
  const jobJobs = await jobSeconds.init();

  t.deepEqual(globalJobs[0].interval, jobJobs[0].interval);

  const globalNext = nextRun(later.schedule(globalJobs[0].interval), fixedNow);
  const jobNext = nextRun(later.schedule(jobJobs[0].interval), fixedNow);
  t.is(globalNext.getTime(), jobNext.getTime());
  t.is(globalNext.getTime() - fixedNow.getTime(), expectedDelayMs);
});

test('job-level hasSeconds false overrides a seconds-enabled global default', async (t) => {
  const bree = new Bree({
    root: false,
    logger,
    hasSeconds: true,
    jobs: [
      {
        name: 'five-field-override',
        path: noop,
        cron: cronExpression,
        hasSeconds: false
      }
    ]
  });

  await t.notThrowsAsync(bree.init());
  t.deepEqual(
    bree.config.jobs[0].interval,
    later.parse.cron(cronExpression, false)
  );
});

test('a six-field cron without an enabled seconds switch names the cron value and flag', async (t) => {
  const bree = new Bree({
    root: false,
    logger,
    jobs: [{ name: 'missing-seconds', path: noop, cron: secondsCronExpression }]
  });

  const error = await t.throwsAsync(bree.init());
  t.regex(
    error.message,
    /field "cron"="0 30 3 \* \* \*" with hasSeconds=false/
  );
  t.regex(error.message, /Expected 5 values, but got 6/);
});

test.serial(
  'reloading a cron job preserves the exact next scheduling delay',
  async (t) => {
    const clock = FakeTimers.install({ now: fixedNow.getTime() });
    const delays = [];
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = (callback, delay, ...args) => {
      delays.push(delay);
      return originalSetTimeout(callback, delay, ...args);
    };

    const bree = new Bree({
      root: false,
      logger,
      jobs: [{ name: 'timing-cron', path: noop, cron: cronExpression }]
    });

    try {
      await bree.init();
      await bree.start('timing-cron');
      const beforeReloadDelay = delays[delays.length - 1];
      t.is(beforeReloadDelay, expectedDelayMs);
      bree.removeSafeTimer('intervals', 'timing-cron');

      delays.length = 0;
      await bree.reload([
        { name: 'timing-cron', path: noop, cron: cronExpression }
      ]);
      await bree.start('timing-cron');
      const afterReloadDelay = delays[delays.length - 1];

      t.is(afterReloadDelay, beforeReloadDelay);
      bree.removeSafeTimer('intervals', 'timing-cron');
    } finally {
      global.setTimeout = originalSetTimeout;
      clock.uninstall();
    }
  }
);

test.serial(
  'reload reconciles an active cron timer without changing its delay',
  async (t) => {
    const clock = FakeTimers.install({ now: fixedNow.getTime() });
    const delays = [];
    const originalSetTimeout = global.setTimeout;
    global.setTimeout = (callback, delay, ...args) => {
      delays.push(delay);
      return originalSetTimeout(callback, delay, ...args);
    };

    const bree = new Bree({
      root: false,
      logger,
      jobs: [{ name: 'active-cron', path: noop, cron: cronExpression }]
    });

    try {
      await bree.start('active-cron');
      t.is(delays[delays.length - 1], expectedDelayMs);
      t.true(bree.intervals.has('active-cron'));

      delays.length = 0;
      await bree.reload([
        { name: 'active-cron', path: noop, cron: cronExpression }
      ]);

      t.true(bree.intervals.has('active-cron'));
      t.deepEqual(delays, [expectedDelayMs]);
      bree.removeSafeTimer('intervals', 'active-cron');
    } finally {
      global.setTimeout = originalSetTimeout;
      clock.uninstall();
    }
  }
);
