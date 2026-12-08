const humanInterval = require('human-interval');
const later = require('@breejs/later');
const ms = require('ms');

/**
 * Returns true if `val` is a string and it's not blank.
 *
 * @param {any} value
 * @returns {boolean}
 */
const isSANB = (value) => {
  return typeof value === 'string' && value.trim().length > 0;
};

/**
 * Naively checks if passed value is of later.js schedule format (https://breejs.github.io/later/schedules.html)
 *
 * @param {*} value to check for schedule format
 * @returns {boolean}
 */
const isSchedule = (value) => {
  return typeof value === 'object' && Array.isArray(value.schedules);
};

/**
 * Extracts job name from job definition
 *
 * @param {string | Object | Function} job definition
 * @returns {string}
 */
const getName = (job) => {
  if (isSANB(job)) return job;
  if (typeof job === 'object' && isSANB(job.name)) return job.name;
  if (typeof job === 'function' && isSANB(job.name)) return job.name;
};

/**
 * Parses provided value into millisecond
 *
 * @param {string} _value
 */
const getHumanToMs = (_value) => {
  const value = humanInterval(_value);
  if (Number.isNaN(value)) return ms(_value);
  return value;
};

/**
 * Parses schedule value into "later" schedule object or milliseconds
 *
 * @param {boolean | string | number | Object} value
 * @returns {number | boolean | Object}
 */
const parseValue = (value) => {
  const originalValue = value;

  if (value === false) return value;

  if (isSchedule(value)) return value;

  if (isSANB(value)) {
    const schedule = later.schedule(later.parse.text(value));
    if (schedule.isValid()) return later.parse.text(value);
    value = getHumanToMs(value);
    if (value === 0) {
      // There is a bug in the human-interval library that causes some invalid
      // strings to be parsed as valid, returning 0 as output (instead of NaN).
      // Since the user is using a String to define the interval, it is most
      // likely that he/she is not trying to set it to 0ms.
      // Hence, this must be an error.
      throw new Error(
        `Value "${originalValue}" is not a String parseable by \`later.parse.text\` (see <https://breejs.github.io/later/parsers.html#text> for examples)`
      );
    }
  }

  if (!Number.isFinite(value) || value < 0)
    throw new Error(
      `Value "${originalValue}" must be a finite number >= 0 or a String parseable by \`later.parse.text\` (see <https://breejs.github.io/later/parsers.html#text> for examples)`
    );

  return value;
};

/**
 * Processes job objects extracting their names
 * Can conditionaly skip records by their index
 *
 * @param {any[]} jobs
 * @param {number} excludeIndex
 * @returns {string[]} job names
 */
const getJobNames = (jobs, excludeIndex) => {
  const names = [];

  for (const [i, job] of jobs.entries()) {
    if (i === excludeIndex) continue;

    const name = getName(job);

    if (name) names.push(name);
  }

  return names;
};

/**
 * Counts valid job names in one pass.
 *
 * @param {any[]} jobs
 * @returns {Map<string, number>}
 */
const getNameCounts = (jobs) => {
  const counts = new Map();

  if (!Array.isArray(jobs)) return counts;

  for (const job of jobs) {
    const name = getName(job);
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }

  return counts;
};

/**
 * Returns every name that occurs more than once.  All occurrences of a
 * duplicated name remain part of the result so validation can report each
 * original job index separately.
 *
 * @param {any[]} jobs
 * @returns {Set<string>}
 */
const getDuplicateNames = (jobs) => {
  const duplicateNames = new Set();

  for (const [name, count] of getNameCounts(jobs)) {
    if (count > 1) duplicateNames.add(name);
  }

  return duplicateNames;
};

/**
 * Processes job name to generate a partial path for the job
 * Allows for resiliancy when the path extensions are either
 * provided or not on both default and accepted extensions
 *
 * @param {string} name
 * @param {number} acceptedExtensions
 * @param {string} defaultExtension
 * @returns {string} job path
 */
const getJobPath = (name, acceptedExtensions, defaultExtension) => {
  const extFindArray = acceptedExtensions.map((ext) => {
    return ext.startsWith('.') ? ext : `.${ext}`;
  });

  const hasExt = extFindArray.find((ext) => name.endsWith(ext));

  if (hasExt) return name;

  return defaultExtension.startsWith('.')
    ? `${name}${defaultExtension}`
    : `${name}.${defaultExtension}`;
};

module.exports = {
  getHumanToMs,
  getDuplicateNames,
  getNameCounts,
  getJobNames,
  getJobPath,
  getName,
  isSANB,
  isSchedule,
  parseValue
};
