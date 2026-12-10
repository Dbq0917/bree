const process = require('node:process');
const { workerData } = require('node:worker_threads');

const counter = workerData && workerData.counter;
if (counter) {
  const active = Atomics.add(counter, 0, 1) + 1;
  let max = Atomics.load(counter, 1);
  while (
    active > max &&
    Atomics.compareExchange(counter, 1, max, active) !== max
  ) {
    max = Atomics.load(counter, 1);
  }
}

setTimeout(() => {
  if (counter) Atomics.sub(counter, 0, 1);
  process.exit(0);
}, 30);
