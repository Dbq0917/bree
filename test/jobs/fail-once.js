const fs = require('node:fs');
const process = require('node:process');
const { parentPort, workerData } = require('node:worker_threads');

if (workerData && workerData.marker && fs.existsSync(workerData.marker)) {
  if (parentPort) parentPort.postMessage('done');
} else {
  if (workerData && workerData.marker) {
    fs.writeFileSync(workerData.marker, 'failed once');
  }

  process.exit(1);
}
