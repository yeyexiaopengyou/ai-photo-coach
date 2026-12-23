'use strict';

const topology = require('./topology');
const scoring = require('./scoring');
const quarantine = require('./quarantine');
const engine = require('./engine');
const scenariosFallback = require('./scenarios-fallback');

module.exports = {
  ...topology,
  ...scoring,
  ...quarantine,
  ...engine,
  ...scenariosFallback,
};
