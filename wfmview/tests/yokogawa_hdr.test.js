// Yokogawa .hdr files show the same block as the Python library.
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadViewer } = require('./harness');

loadViewer();

test('the first block of the first group is shown', () => {
    const trace = (name) => ({
        name, blockSize: 2, byteNum: 2, isSigned: true, isFloat: false,
        vResolution: 0.5, vOffset: 1, hResolution: 1e-3, hOffset: 0, vIllegal: null,
    });
    const hdr = {
        endian: 'Ltl', dataFormat: 'TRACE', dataOffset: 0, model: 'DL850',
        groups: [
            { blockNumber: 2, traces: [trace('CH1'), trace('CH2')] },
            { blockNumber: 2, traces: [trace('CH3')] },
        ],
    };
    const samples = Int16Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

    const channels = yokogawaExtractChannels(hdr, samples.buffer, 'a.hdr').channels;

    assert.deepEqual(channels.map((channel) => channel.name), ['CH1', 'CH2']);
    assert.deepEqual(Array.from(channels[0].volts), [1, 1.5]);
    assert.deepEqual(Array.from(channels[1].volts), [3, 3.5]);
});

test('a file without groups has no channels', () => {
    const hdr = { endian: 'Ltl', groups: [] };
    assert.deepEqual(yokogawaExtractChannels(hdr, new ArrayBuffer(0), 'a.hdr').channels, []);
});
