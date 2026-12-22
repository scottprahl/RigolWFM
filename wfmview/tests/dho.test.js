// The samples of DHO files are found after a run of zeros.
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadViewer } = require('./harness');

loadViewer();

test('zeros in the count of samples are not padding', () => {
    for (const points of [10000, 1000000, 10000000, 25000000]) {
        for (const padding of [0, 12]) {
            const buffer = new ArrayBuffer(padding + 40 + 16);
            const view = new DataView(buffer, padding);
            view.setUint32(0, 4 * points, true);
            view.setUint32(8, 0x6FC60A1F, true);
            view.setUint32(16, 5, true);
            view.setUint32(24, points, true);
            view.setUint32(28, points, true);

            const found = findDhoDataSection(buffer, 0, true);

            assert.equal(found.nPts, points);
            assert.equal(found.nChannels, 4);
            assert.equal(found.dataStart, padding + 40);
        }
    }
});
