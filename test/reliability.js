const fs = require('node:fs');
const path = require('node:path');
const test = require('ava');
const Bree = require('../src');

const root = path.join(__dirname, 'jobs');
const jobPath = (name) => path.join(root, name);

const waitFor = (emitter, event, count = 1, timeout = 5000) => {
  return new Promise((resolve, reject) => {
    let seen = 0;
    const timer = setTimeout(() => {
      emitter.removeListener(event, listener);
      reject(new Error(`Timed out waiting for "${event}"`));
    }, timeout);

    const listener = (...args) => {
      seen += 1;
      if (seen < count) return;
      clearTimeout(timer);
      emitter.removeListener(event, listener);
      resolve(args);
    };

    emitter.on(event, listener);
  });
};

test.serial(
  'hanging jobs are terminated and retried with the last error recorded',
  async (t) => {
    const bree = new Bree({
      root,
      logger: false,
      maxConcurrency: 4,
      jobs: [
        {
          name: 'hang',
          closeWorkerAfterMs: 200,
          maxRetries: 1,
          retryDelay: 50
        }
      ]
    });

    const retry = waitFor(bree, 'job retry');
    const failure = waitFor(bree, 'job failed');
    await bree.run('hang');

    const [, retryError, retryMeta] = await retry;
    t.is(retryError.code, 'ETIMEDOUT');
    t.is(retryMeta.attempt, 1);
    t.is(retryMeta.nextAttempt, 2);

    const [, error, meta] = await failure;
    t.is(error.code, 'ETIMEDOUT');
    t.is(meta.attempts, 2);
    t.true(meta.timedOut);
    t.false(meta.willRetry);

    const job = bree.config.jobs.find((j) => j.name === 'hang');
    t.is(bree.lastErrors.get('hang'), error);
    t.is(bree.failures.get('hang').attempts, 2);
    t.is(job.lastError, error);
  }
);

test.serial('a failed job succeeds on retry', async (t) => {
  const marker = path.join(
    '/tmp',
    `bree-retry-${process.pid}-${Date.now()}.marker`
  );
  const bree = new Bree({
    root,
    logger: false,
    jobs: [
      {
        name: 'fail-once',
        path: jobPath('fail-once.js'),
        maxRetries: 1,
        retryDelay: 20,
        worker: { workerData: { marker } }
      }
    ]
  });

  const completed = waitFor(bree, 'job completed');
  await bree.run('fail-once');
  const [, meta] = await completed;

  t.is(meta.attempt, 2);
  t.is(bree.config.jobs[0].lastAttempts, 2);
  t.regex(bree.config.jobs[0].lastError.message, /exited with code 1/);
  fs.promises.unlink(marker).catch(() => {});
});

test.serial('maxConcurrency caps active workers', async (t) => {
  const counter = new Int32Array(new SharedArrayBuffer(8));
  const jobs = Array.from({ length: 24 }, (_, index) => ({
    name: `concurrency-${index}`,
    path: jobPath('concurrency.js'),
    worker: { workerData: { counter } }
  }));
  const bree = new Bree({
    root,
    jobs,
    logger: false,
    maxConcurrency: 3
  });

  const completed = waitFor(bree, 'job completed', jobs.length, 10_000);
  await bree.run();
  await completed;

  t.true(Atomics.load(counter, 1) <= 3);
  t.true(Atomics.load(counter, 1) > 1);
  t.is(bree.workers.size, 0);
});

test.serial(
  'a timed out job does not stop the rest of the batch',
  async (t) => {
    const jobs = [
      { name: 'hang', closeWorkerAfterMs: 100 },
      ...Array.from({ length: 12 }, (_, index) => ({
        name: `basic-${index}`,
        path: jobPath('basic.js')
      }))
    ];
    const bree = new Bree({ root, jobs, logger: false, maxConcurrency: 2 });

    const failed = waitFor(bree, 'job failed');
    const completed = waitFor(bree, 'job completed', 12);
    await bree.run();

    const [, error] = await failed;
    t.is(error.code, 'ETIMEDOUT');
    await completed;
    t.is(bree.workers.size, 0);
  }
);
