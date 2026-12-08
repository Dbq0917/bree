const path = require('node:path');
const test = require('ava');
const Bree = require('../src');

const jobFile = path.join(__dirname, 'jobs', 'basic.js');

const countMatches = (text, pattern) => (text.match(pattern) || []).length;

test('init reports every duplicate index and does not flag a single name', async (t) => {
  const bree = new Bree({
    root: false,
    logger: false,
    jobs: [
      { name: 'dup', path: jobFile },
      { name: 'only', path: jobFile },
      { name: 'dup', path: jobFile }
    ]
  });

  const error = await t.throwsAsync(bree.init());

  t.regex(error.message, /Job #1 has a duplicate job name of dup/);
  t.regex(error.message, /Job #3 has a duplicate job name of dup/);
  t.is(countMatches(error.message, /has a duplicate job name of dup/g), 2);
  t.notRegex(error.message, /Job #2 has a duplicate/);
  t.false(bree._init);
});

test('add checks the combined registry once and keeps incoming order', async (t) => {
  const bree = new Bree({
    root: false,
    logger: false,
    jobs: [{ name: 'existing', path: jobFile }]
  });
  await bree.init();

  const error = await t.throwsAsync(
    bree.add([
      { name: 'existing', path: jobFile },
      { name: 'incoming-only', path: jobFile },
      { name: 'existing', path: jobFile }
    ])
  );

  t.regex(error.message, /Job #1 has a duplicate job name of existing/);
  t.regex(error.message, /Job #3 has a duplicate job name of existing/);
  t.is(bree.config.jobs.length, 1);
  t.is(bree.jobIndex.size, 1);

  const added = await bree.add([
    { name: 'added-one', path: jobFile },
    { name: 'added-two', path: jobFile }
  ]);

  t.deepEqual(
    added.map((job) => job.name),
    ['added-one', 'added-two']
  );
  t.deepEqual(
    bree.config.jobs.map((job) => job.name),
    ['existing', 'added-one', 'added-two']
  );
  t.is(bree.jobIndex.get('added-two'), bree.config.jobs[2]);
});

test('name lookup and removal use the index while preserving registration order', async (t) => {
  const bree = new Bree({
    root: false,
    logger: false,
    jobs: [
      { name: 'zeta', path: jobFile },
      { name: 'alpha', path: jobFile },
      { name: 'mid', path: jobFile, cron: '* * * * *' }
    ]
  });

  await bree.init();

  t.is(bree.jobIndex.get('alpha'), bree.config.jobs[1]);
  t.is(bree.jobIndex.getIndex('alpha'), 1);
  t.deepEqual(bree.jobIndex.getIndices('alpha'), [1]);
  t.is(bree.getWorkerMetadata('alpha', { message: 'ok' }).message, 'ok');

  await bree.remove('alpha');

  t.deepEqual(
    bree.config.jobs.map((job) => job.name),
    ['zeta', 'mid']
  );
  t.is(bree.jobIndex.get('alpha'), undefined);
  await t.throwsAsync(bree.remove('alpha'), {
    message: /Job "alpha" does not exist/
  });
});

test('repeated invalid schedules still name each job and do not implicate valid jobs', async (t) => {
  const bree = new Bree({
    root: false,
    logger: false,
    jobs: [
      { name: 'bad-one', path: jobFile, cron: 'not a cron' },
      { name: 'good-one', path: jobFile, cron: '* * * * *' },
      { name: 'bad-two', path: jobFile, cron: 'not a cron' },
      { name: 'good-two', path: jobFile, cron: '* * * * *' }
    ]
  });

  const error = await t.throwsAsync(bree.init());

  t.is(countMatches(error.message, /named "bad-one"/g), 1);
  t.is(countMatches(error.message, /named "bad-two"/g), 1);
  t.is(countMatches(error.message, /had an invalid cron pattern/g), 2);
  t.false(error.message.includes('good-one'));
  t.false(error.message.includes('good-two'));
});
