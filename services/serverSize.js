'use strict';

const PROFILES = Object.freeze([
    { id: 'day-one', min: 0, max: 49, label: 'Day one' },
    { id: 'small', min: 50, max: 499, label: 'Small' },
    { id: 'medium', min: 500, max: 4999, label: 'Medium' },
    { id: 'large', min: 5000, max: Infinity, label: 'Large' }
]);

function getSizeProfile(memberCount) {
    const count = Number(memberCount);
    if (!Number.isFinite(count) || count < 0) {
        throw new TypeError('Guild member count must be a non-negative finite number.');
    }
    return PROFILES.find(profile => count >= profile.min && count <= profile.max);
}

function getRecommendedFeatures(memberCount) {
    const profile = getSizeProfile(memberCount);
    return {
        profile: profile.id,
        avoidCrowdDependentAutomation: profile.id === 'day-one',
        batchBackgroundWork: profile.id === 'large',
        useMemberCacheForCounts: false
    };
}

module.exports = { PROFILES, getSizeProfile, getRecommendedFeatures };
