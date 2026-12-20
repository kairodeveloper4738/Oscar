'use strict';

const assert = require('assert');
const { getSizeProfile, getRecommendedFeatures } = require('../services/serverSize');
const features = require('../services/features');

assert.equal(getSizeProfile(0).id, 'day-one');
assert.equal(getSizeProfile(1).id, 'day-one');
assert.equal(getSizeProfile(49).id, 'day-one');
assert.equal(getSizeProfile(50).id, 'small');
assert.equal(getSizeProfile(499).id, 'small');
assert.equal(getSizeProfile(500).id, 'medium');
assert.equal(getSizeProfile(4999).id, 'medium');
assert.equal(getSizeProfile(5000).id, 'large');
assert.equal(getSizeProfile(5_000_000).id, 'large');
assert.equal(getRecommendedFeatures(5_000_000).batchBackgroundWork, true);
assert.equal(getRecommendedFeatures(1).avoidCrowdDependentAutomation, true);
assert.throws(() => getSizeProfile(-1), TypeError);
assert.throws(() => getSizeProfile(NaN), TypeError);
assert(features.FEATURES.length >= 15);
assert.equal(features.getFeature('feedback').id, 'feedback');
assert.equal(features.getFeature('missing'), null);
assert.equal(features.isFeatureSuitable('ban-evasion-hints', 1), false);
assert.equal(features.isFeatureSuitable('ban-evasion-hints', 5000), true);
assert.equal(features.getFeatureState('feedback', { feedback: 1 }), 'on');
assert.equal(features.getFeatureState('feedback', { feedback: 0 }), 'off');
assert.equal(features.getFeatureState('feedback', {}), 'needs-setup');
console.log('serverSize/features tests passed');
