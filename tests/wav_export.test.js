// WAV export must use the unsigned 8-bit PCM midpoint for a flat trace.
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadViewer } = require('./harness');

loadViewer();

test('flat traces export as unsigned 8-bit PCM silence', () => {
    loadedFiles = [{
        id: 1,
        result: { channels: [{
            name: 'CH1',
            times: Float64Array.from([0, 1e-6, 2e-6]),
            volts: Float64Array.from([2.5, 2.5, 2.5]),
        }] },
        channelEnabled: [true],
    }];
    activeFileId = 1;
    currentFilename = 'flat';
    let capture;
    triggerDownload = (data, filename) => { capture = { data, filename }; };

    doExportWAV();

    assert.equal(capture.filename, 'flat.wav');
    const view = new DataView(capture.data);
    assert.equal(view.getUint16(22, true), 1);
    assert.equal(view.getUint16(34, true), 8);
    assert.deepEqual(Array.from(new Uint8Array(capture.data, 44)), [128, 128, 128]);
});

test('a slow capture has a sample rate of at least 1 Hz', () => {
    loadedFiles = [{
        id: 1,
        result: { channels: [{
            name: 'CH1',
            times: Float64Array.from([0, 5, 10]),
            volts: Float64Array.from([0, 1, 2]),
        }] },
        channelEnabled: [true],
    }];
    activeFileId = 1;
    currentFilename = 'slow';
    let capture;
    triggerDownload = (data) => { capture = data; };

    doExportWAV();

    assert.equal(new DataView(capture).getUint32(24, true), 1);
});
