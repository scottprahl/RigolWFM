// ISF samples end where the header says, even when the last one looks like a newline.
'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { loadViewer } = require('./harness');

loadViewer();

/** Parse int16 samples followed by `ending`, without the Kaitai runtime. */
function parse(samples, ending, byteCount) {
    const bytes = [];
    for (const sample of samples) {
        bytes.push((sample >> 8) & 0xFF, sample & 0xFF);
    }
    global.KaitaiStream = function KaitaiStream() {};
    global.TektronixInternalIsf = {
        TektronixInternalIsf: function TektronixInternalIsf() {
            this.headerText = `:WFMP:BYT_N 2;BYT_O MSB;NR_P ${samples.length};PT_F Y;YMU 1.0;:CURV `;
            this.byteCountStr = byteCount === undefined ? String(bytes.length) : byteCount;
            this.curveData = Uint8Array.from(bytes.concat(ending));
        },
    };
    return Array.from(parseIsf(new ArrayBuffer(0)).channels[0].volts);
}

test('a last sample that looks like a newline is kept', () => {
    for (const last of [0x0A, 0x0D, 0x0D0A, 0x0A0A]) {
        for (const ending of [[], [0x0A], [0x0D, 0x0A]]) {
            assert.deepEqual(parse([1, 2, last], ending), [1, 2, last]);
        }
    }
});

test('a block without a byte count ends after NR_PT samples', () => {
    assert.deepEqual(parse([1, 2, 10], [0x0A], ''), [1, 2, 10]);
});
