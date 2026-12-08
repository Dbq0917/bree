const test = require('ava');
const JobNameIndex = require('../src/job-name-index');

test('index returns the first matching job and keeps duplicate indices in order', (t) => {
  const jobs = [
    { name: 'alpha', value: 1 },
    { name: 'beta', value: 2 },
    { name: 'alpha', value: 3 }
  ];
  const index = new JobNameIndex(jobs);

  t.is(index.get('alpha'), jobs[0]);
  t.is(index.get('beta'), jobs[1]);
  t.is(index.get('missing'), undefined);
  t.is(index.getIndex('alpha'), 0);
  t.deepEqual(index.getIndices('alpha'), [0, 2]);
  t.deepEqual(index.getAll('alpha'), [jobs[0], jobs[2]]);
  t.deepEqual(index.getIndices('beta'), [1]);
  t.deepEqual(index.getAll('beta'), [jobs[1]]);
  t.true(index.has('alpha'));
  t.false(index.has('missing'));
  t.is(index.size, 2);
});

test('index ignores jobs without a valid name', (t) => {
  const index = new JobNameIndex([
    'named',
    '',
    { name: '   ' },
    { name: 42 },
    () => {}
  ]);

  t.is(index.get('named'), 'named');
  t.deepEqual(index.getIndices('named'), [0]);
  t.is(index.size, 1);
});

test('rebuild follows the current array after removals', (t) => {
  const jobs = [{ name: 'one' }, { name: 'two' }, { name: 'three' }];
  const index = new JobNameIndex(jobs);

  jobs.splice(1, 1);
  index.rebuild(jobs);

  t.is(index.get('two'), undefined);
  t.is(index.get('three'), jobs[1]);
  t.deepEqual(index.getIndices('three'), [1]);
  t.deepEqual(index.getAll('one'), [jobs[0]]);
});
