const { getName } = require('./job-utils');

const missingIndices = [];

/**
 * Name index that preserves the original job-array positions.
 *
 * Each name maps to the indices of every matching job.  Groups are stored in
 * registration order, so duplicate names can still be reported one entry at
 * a time by their original sequence numbers.
 */
class JobNameIndex {
  constructor(jobs = []) {
    this.jobs = [];
    this.byName = new Map();
    this.rebuild(jobs);
  }

  rebuild(jobs) {
    this.jobs = Array.isArray(jobs) ? jobs : [];
    this.byName.clear();

    for (let index = 0; index < this.jobs.length; index += 1) {
      const name = getName(this.jobs[index]);
      if (!name) continue;

      let indices = this.byName.get(name);
      if (!indices) {
        indices = [];
        this.byName.set(name, indices);
      }

      indices.push(index);
    }

    return this;
  }

  get(name) {
    const indices = this.byName.get(name);
    return indices && indices.length > 0 ? this.jobs[indices[0]] : undefined;
  }

  getIndex(name) {
    const indices = this.byName.get(name);
    return indices && indices.length > 0 ? indices[0] : -1;
  }

  getIndices(name) {
    return this.byName.get(name) || missingIndices;
  }

  getAll(name) {
    const indices = this.byName.get(name);
    if (!indices) return [];
    return indices.map((index) => this.jobs[index]);
  }

  has(name) {
    return this.byName.has(name);
  }

  get size() {
    return this.byName.size;
  }
}

module.exports = JobNameIndex;
module.exports.JobNameIndex = JobNameIndex;
