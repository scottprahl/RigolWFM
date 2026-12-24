'use strict';

var TRACE_BASE_PALETTE = [
    '#4477aa', '#ee6677', '#228833', '#ccbb44',
    '#66ccee', '#aa3377', '#bbbbbb',
];
var TRACE_STYLE_CYCLE = [
    { id: 'solid', dash: [], cap: 'round' },
    { id: 'dashed', dash: [10, 6], cap: 'butt' },
    { id: 'dotted', dash: [1.5, 5], cap: 'round' },
];
var CH_COLORS = TRACE_BASE_PALETTE.slice(0, 4);
var FONT_PX = 20;
var M = { l: 115, r: 40, t: 20, b: 55 };
var GRAPH_BRAND = 'RigolWFM';
var DHO_FILE_HEADER_SIZE = 24;
var DHO_BLOCK_HEADER_SIZE = 12;
var DHO_ADC_MIDPOINT = 32768;
var DHO_X_INCREMENT_SCALE = 1e-8;
// DHO824 .wfm captures use 0.8 ns units here; 1.0 ns makes the trace 25%
// wider than the matching official .bin export.
var DHO_X_INCREMENT_SCALE_DHO800 = 8e-10;

function hslToHex(h, s, l) {
    var hh = ((h % 360) + 360) % 360 / 360;
    var ss = Math.max(0, Math.min(100, s)) / 100;
    var ll = Math.max(0, Math.min(100, l)) / 100;

    function hueToRgb(p, q, t) {
        var tt = t;
        if (tt < 0) {
            tt += 1;
        }
        if (tt > 1) {
            tt -= 1;
        }
        if (tt < 1 / 6) {
            return p + (q - p) * 6 * tt;
        }
        if (tt < 1 / 2) {
            return q;
        }
        if (tt < 2 / 3) {
            return p + (q - p) * (2 / 3 - tt) * 6;
        }
        return p;
    }

    var q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
    var p = 2 * ll - q;
    var rgb = [
        hueToRgb(p, q, hh + 1 / 3),
        hueToRgb(p, q, hh),
        hueToRgb(p, q, hh - 1 / 3),
    ];

    return '#' + rgb.map(function(value) {
        return Math.round(value * 255).toString(16).padStart(2, '0');
    }).join('');
}

function fmtSI(val, unit) {
    var abs = Math.abs(val);
    var pfx;
    var div;
    if (abs === 0) {
        return '0 ' + unit;
    }
    if (abs >= 1e9) {
        pfx = 'G';
        div = 1e9;
    } else if (abs >= 1e6) {
        pfx = 'M';
        div = 1e6;
    } else if (abs >= 1e3) {
        pfx = 'k';
        div = 1e3;
    } else if (abs >= 1) {
        pfx = '';
        div = 1;
    } else if (abs >= 1e-3) {
        pfx = 'm';
        div = 1e-3;
    } else if (abs >= 1e-6) {
        pfx = '\u00b5';
        div = 1e-6;
    } else if (abs >= 1e-9) {
        pfx = 'n';
        div = 1e-9;
    } else {
        pfx = 'p';
        div = 1e-12;
    }
    return (val / div).toPrecision(3) + '\u202f' + pfx + unit;
}

function enumName(enumObj, value) {
    if (enumObj && Object.prototype.hasOwnProperty.call(enumObj, value)) {
        return String(enumObj[value]);
    }
    return String(value);
}

function titleBool(value) {
    return value ? 'True' : 'False';
}

function bestScaleInfo(number) {
    var absnr = Math.abs(number);
    var thresholds = [
        [0.99999999e-9, 1e12, 'p'],
        [0.99999999e-6, 1e9, 'n'],
        [0.99999999e-3, 1e6, '\u00b5'],
        [0.99999999, 1e3, 'm'],
        [0.99999999e3, 1, ' '],
        [0.99999999e6, 1e-3, 'k'],
        [0.999999991e9, 1e-6, 'M'],
    ];

    if (absnr === 0) {
        return [1, ' '];
    }

    for (var i = 0; i < thresholds.length; i++) {
        if (absnr < thresholds[i][0]) {
            return [thresholds[i][1], thresholds[i][2]];
        }
    }

    return [1e-9, 'G'];
}

function engineeringString(number, digits) {
    var scaled = bestScaleInfo(number);
    return (number * scaled[0]).toFixed(digits) + ' ' + scaled[1];
}

function compactEngineeringValue(number, unit) {
    if (!Number.isFinite(number)) {
        return '';
    }
    if (number === 0) {
        return '0' + unit;
    }
    var scaled = bestScaleInfo(number);
    var prefix = scaled[1].trim();
    var value = Number((number * scaled[0]).toPrecision(3)).toString();
    return value + prefix + unit;
}

function sweepName(value) {
    return { 0: 'AUTO', 1: 'NORMAL', 2: 'SINGLE' }[value] || String(value);
}

function triggerCouplingName(value) {
    return { 0: 'DC', 1: 'LF', 2: 'HF', 3: 'AC' }[value] || String(value);
}

function ds2000SourceName(value) {
    if (value === 0) {
        return 'CH1';
    }
    if (value === 1) {
        return 'CH2';
    }
    if (value === 2) {
        return 'EXT';
    }
    if (value === 3) {
        return 'AC LINE';
    }
    if (value >= 4 && value < 20) {
        return 'D' + (value - 4);
    }
    return '';
}

function ds2000TriggerModeName(value) {
    if (value === 30) {
        return 'Edge';
    }
    return '';
}

function decode2000Trigger(h) {
    var setup = h.setup;
    if (!setup || !setup.triggerLevels) {
        return null;
    }

    var inputLevels = {
        CH1: setup.triggerLevels.ch1LevelUv * 1e-6,
        CH2: setup.triggerLevels.ch2LevelUv * 1e-6,
        EXT: setup.triggerLevels.extLevelUv * 1e-6,
    };
    var hasMeaningfulSetup = setup.triggerHoldoffNs !== 0 ||
        inputLevels.CH1 !== 0 || inputLevels.CH2 !== 0 || inputLevels.EXT !== 0;
    if (!hasMeaningfulSetup) {
        return null;
    }

    var info = {
        inputLevels: inputLevels,
    };

    if (setup.triggerSourcePrimary === setup.triggerSourceShadow) {
        var source = ds2000SourceName(setup.triggerSourcePrimary);
        if (source) {
            info.source = source;
            if (Object.prototype.hasOwnProperty.call(inputLevels, source)) {
                info.level = inputLevels[source];
            }
        }
    }

    var mode = ds2000TriggerModeName(setup.triggerModeCode);
    if (mode) {
        info.mode = mode;
    }

    return info;
}

function scaled4000TriggerLevels(levelBlock, probeValues) {
    return {
        CH1: levelBlock.ch1LevelUv * 1e-6 * probeValues[0],
        CH2: levelBlock.ch2LevelUv * 1e-6 * probeValues[1],
        CH3: levelBlock.ch3LevelUv * 1e-6 * probeValues[2],
        CH4: levelBlock.ch4LevelUv * 1e-6 * probeValues[3],
        EXT: levelBlock.extLevelUv * 1e-6,
    };
}

function decode4000Trigger(h) {
    var setup = h.setup;
    if (!setup) {
        return null;
    }

    var probeValues = h.ch.map(function(ch) {
        return ch.probeValue || 1;
    });

    if (
        setup.modernTriggerLevels &&
        Object.prototype.hasOwnProperty.call(Rigol4000Wfm.Rigol4000Wfm.TriggerModeEnum, setup.modernTriggerMode) &&
        Object.prototype.hasOwnProperty.call(Rigol4000Wfm.Rigol4000Wfm.TriggerSourceEnum, setup.modernTriggerSource)
    ) {
        var inputLevels = scaled4000TriggerLevels(setup.modernTriggerLevels, probeValues);
        var source = enumName(Rigol4000Wfm.Rigol4000Wfm.TriggerSourceEnum, setup.modernTriggerSource).toUpperCase();
        var info = {
            mode: enumName(Rigol4000Wfm.Rigol4000Wfm.TriggerModeEnum, setup.modernTriggerMode).toLowerCase(),
            source: source,
            inputLevels: inputLevels,
        };
        if (Object.prototype.hasOwnProperty.call(inputLevels, source)) {
            info.level = inputLevels[source];
        }
        info.mode = info.mode.charAt(0).toUpperCase() + info.mode.slice(1);
        return info;
    }

    if (setup.legacyTriggerLevels) {
        return {
            inputLevels: scaled4000TriggerLevels(setup.legacyTriggerLevels, probeValues),
        };
    }

    return null;
}

function modelFromFrameString(frameString, fallback) {
    if (frameString && frameString.indexOf(':') >= 0) {
        return frameString.split(':', 1)[0];
    }
    return frameString || fallback;
}

function splitFrameString(frameString) {
    if (frameString && frameString.indexOf(':') >= 0) {
        return {
            model: frameString.split(':', 1)[0].trim(),
            serial: frameString.substring(frameString.indexOf(':') + 1).trim(),
        };
    }
    return {
        model: (frameString || '').trim(),
        serial: '',
    };
}

function dhoFamilyLabel(model, fallback) {
    var text = String(model || '').toUpperCase();
    if (/^(?:DHO|HDO)8/.test(text)) {
        return 'DHO800';
    }
    if (/^(?:DHO|HDO)1/.test(text)) {
        return 'DHO1000';
    }
    return fallback;
}

function channelNumberFromName(name, fallback) {
    var text = String(name || '').trim();
    var match = /^CH\s*([1-4])$/i.exec(text);
    if (match) {
        return parseInt(match[1], 10);
    }
    if (/^[1-4]$/.test(text)) {
        return parseInt(text, 10);
    }
    return fallback;
}

function normalizedChannelName(name, fallbackNumber) {
    var text = String(name || '').trim();
    if (!text) {
        return 'CH' + fallbackNumber;
    }
    if (/^[1-4]$/.test(text)) {
        return 'CH' + text;
    }
    if (/^CH\s*[1-4]$/i.test(text)) {
        return text.toUpperCase().replace(/\s+/g, '');
    }
    return text;
}

function proxyRawFromCalibrated(values) {
    var out = new Uint8Array(values.length);
    if (!values.length) {
        return out;
    }

    var low = Infinity;
    var high = -Infinity;
    for (var i = 0; i < values.length; i++) {
        if (Number.isFinite(values[i])) {
            if (values[i] < low) {
                low = values[i];
            }
            if (values[i] > high) {
                high = values[i];
            }
        }
    }
    if (!Number.isFinite(low) || !Number.isFinite(high)) {
        out.fill(127);
        return out;
    }
    if (high <= low) {
        out.fill(127);
        return out;
    }

    var center = (high + low) / 2;
    var halfSpan = Math.max((high - low) / 2, 1e-12);
    for (var j = 0; j < values.length; j++) {
        var raw = 127 - 127 * (values[j] - center) / halfSpan;
        out[j] = Math.max(0, Math.min(255, Math.round(raw)));
    }
    return out;
}

function proxyRawFromDhoVolts(values) {
    var out = new Uint8Array(values.length);
    for (var i = 0; i < values.length; i++) {
        var raw16 = Math.max(0, Math.min(65535, Math.round(values[i] * 1000 + 32768)));
        out[i] = raw16 >> 8;
    }
    return out;
}

function siglentU16le(bytes, offset) {
    if (offset + 1 >= bytes.length) {
        return 0;
    }
    return (bytes[offset] | (bytes[offset + 1] << 8)) >>> 0;
}

function siglentU32le(bytes, offset) {
    if (offset + 3 >= bytes.length) {
        return 0;
    }
    return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function siglentF64le(bytes, offset) {
    if (offset + 7 >= bytes.length) {
        return NaN;
    }
    return new DataView(bytes.buffer, bytes.byteOffset + offset, 8).getFloat64(0, true);
}

function siglentAsciiSlice(bytes, start, stop) {
    var end = Math.min(stop, bytes.length);
    var out = '';
    for (var i = start; i < end && bytes[i]; i++) {
        out += String.fromCharCode(bytes[i]);
    }
    return out.trim();
}

function siglentAllFlags(bytes, offsets) {
    for (var i = 0; i < offsets.length; i++) {
        var value = siglentU32le(bytes, offsets[i]);
        if (value !== 0 && value !== 1) {
            return false;
        }
    }
    return true;
}

function siglentLooksLikeScaled16(bytes, offset) {
    if (offset + 16 > bytes.length) {
        return false;
    }
    var value = siglentF64le(bytes, offset);
    var magnitude = siglentU32le(bytes, offset + 8);
    var unit = siglentU32le(bytes, offset + 12);
    return Number.isFinite(value) && Math.abs(value) < 1e300 && magnitude >= 0 && magnitude <= 16 && unit >= 0 && unit <= 23;
}

function siglentLooksLikeDataWithUnit(bytes, offset) {
    if (offset + 40 > bytes.length) {
        return false;
    }
    var value = siglentF64le(bytes, offset);
    var magnitude = siglentU32le(bytes, offset + 8);
    var basicUnit = siglentU32le(bytes, offset + 12);
    return Number.isFinite(value) && Math.abs(value) < 1e300 && magnitude >= 0 && magnitude <= 16 && basicUnit >= 0 && basicUnit <= 12;
}

function siglentMinPayloadOk(fileSize, dataOffset, enabledCount, points, sampleWidth) {
    if (enabledCount <= 0 || points <= 0 || sampleWidth <= 0) {
        return false;
    }
    return fileSize >= dataOffset + enabledCount * points * sampleWidth;
}

function siglentLooksLikeV6(bytes, fileSize) {
    if (fileSize < 108 || bytes.length < 108 || siglentU32le(bytes, 0) !== 6) {
        return false;
    }
    var headerBytes = siglentU16le(bytes, 4);
    var waveNumber = siglentU32le(bytes, 0x68);
    var module = siglentAsciiSlice(bytes, 0x08, 0x28);
    return headerBytes >= 108 && waveNumber > 0 && Boolean(module);
}

function siglentLooksLikeV5(bytes, fileSize) {
    var enabled = 0;
    if (bytes.length >= 0x7A) {
        enabled += siglentU32le(bytes, 0x76);
    }
    if (bytes.length >= 0xF4) {
        enabled += siglentU32le(bytes, 0xF0);
    }
    if (bytes.length >= 0x198) {
        enabled += siglentU32le(bytes, 0x194);
    }
    if (bytes.length >= 0x23C) {
        enabled += siglentU32le(bytes, 0x238);
    }
    return (
        bytes.length >= 0x1BA2 &&
        siglentU32le(bytes, 0x00) === 5 &&
        siglentLooksLikeScaled16(bytes, 0x1B68) &&
        siglentLooksLikeScaled16(bytes, 0x1B78) &&
        siglentU32le(bytes, 0x1B88) > 0 &&
        siglentMinPayloadOk(fileSize, 0x800, enabled, siglentU32le(bytes, 0x1B88), 1)
    );
}

function siglentV4MathSampleCount(bytes) {
    if (bytes.length < 0x3E0) {
        return 0;
    }
    var total = 0;
    for (var index = 0; index < 4; index++) {
        if (siglentU32le(bytes, 0x280 + 4 * index) === 1) {
            total += siglentU32le(bytes, 0x3D0 + 4 * index);
        }
    }
    return total;
}

function siglentLooksLikeV4(bytes, fileSize) {
    if (bytes.length < 0x280 || siglentU32le(bytes, 0x00) !== 4) {
        return false;
    }
    var enabled = siglentU32le(bytes, 0x08) + siglentU32le(bytes, 0x0C) + siglentU32le(bytes, 0x10) + siglentU32le(bytes, 0x14);
    var dataOffset = siglentU32le(bytes, 0x04);
    // A math (F1-F4) save clears every ch_on flag and stores its length in
    // math_store_len instead, so fall back to the math payload when no analog
    // channel is enabled.
    var traces = enabled > 0 ? enabled : 1;
    var points = enabled > 0 ? siglentU32le(bytes, 0x1EC) : siglentV4MathSampleCount(bytes);
    return (
        dataOffset >= 0x1000 &&
        siglentAllFlags(bytes, [0x08, 0x0C, 0x10, 0x14]) &&
        siglentLooksLikeDataWithUnit(bytes, 0x19C) &&
        siglentLooksLikeDataWithUnit(bytes, 0x1F0) &&
        (bytes[0x264] === 0 || bytes[0x264] === 1) &&
        (bytes[0x265] === 0 || bytes[0x265] === 1) &&
        siglentMinPayloadOk(fileSize, dataOffset, traces, points, bytes[0x264] === 0 ? 1 : 2)
    );
}

function siglentLooksLikeV3(bytes, fileSize) {
    if (bytes.length < 0x280 || siglentU32le(bytes, 0x00) !== 3) {
        return false;
    }
    var enabled = siglentU32le(bytes, 0x04) + siglentU32le(bytes, 0x08) + siglentU32le(bytes, 0x0C) + siglentU32le(bytes, 0x10);
    var points = siglentU32le(bytes, 0x1E8);
    var sampleWidth = bytes[0x260] === 0 ? 1 : 2;
    return (
        siglentAllFlags(bytes, [0x04, 0x08, 0x0C, 0x10]) &&
        siglentLooksLikeDataWithUnit(bytes, 0x198) &&
        siglentLooksLikeDataWithUnit(bytes, 0x1EC) &&
        (bytes[0x260] === 0 || bytes[0x260] === 1) &&
        (bytes[0x261] === 0 || bytes[0x261] === 1) &&
        siglentU32le(bytes, 0x268) >= 1 &&
        siglentU32le(bytes, 0x268) <= 20 &&
        siglentMinPayloadOk(fileSize, 0x800, enabled, points, sampleWidth)
    );
}

function siglentLooksLikeV2(bytes, fileSize) {
    if (bytes.length < 0x261 || siglentU32le(bytes, 0x00) !== 2) {
        return false;
    }
    var enabled = siglentU32le(bytes, 0x04) + siglentU32le(bytes, 0x08) + siglentU32le(bytes, 0x0C) + siglentU32le(bytes, 0x10);
    var points = siglentU32le(bytes, 0x1E8);
    var sampleWidth = bytes[0x260] === 0 ? 1 : 2;
    return (
        siglentAllFlags(bytes, [0x04, 0x08, 0x0C, 0x10]) &&
        siglentLooksLikeDataWithUnit(bytes, 0x198) &&
        siglentLooksLikeDataWithUnit(bytes, 0x1EC) &&
        (bytes[0x260] === 0 || bytes[0x260] === 1) &&
        siglentMinPayloadOk(fileSize, 0x800, enabled, points, sampleWidth)
    );
}

function siglentLooksLikeV1(bytes, fileSize) {
    if (bytes.length < 0x11C) {
        return false;
    }
    var enabled = siglentU32le(bytes, 0x00) + siglentU32le(bytes, 0x04) + siglentU32le(bytes, 0x08) + siglentU32le(bytes, 0x0C);
    var points = siglentU32le(bytes, 0xF4);
    return (
        siglentAllFlags(bytes, [0x00, 0x04, 0x08, 0x0C]) &&
        siglentLooksLikeScaled16(bytes, 0xD4) &&
        siglentLooksLikeScaled16(bytes, 0xF8) &&
        siglentMinPayloadOk(fileSize, 0x800, enabled, points, 1)
    );
}

function siglentLooksLikeV02(bytes, fileSize) {
    if (bytes.length < 0xDEC) {
        return false;
    }
    var enabled = siglentU32le(bytes, 0x44) + siglentU32le(bytes, 0xE8) + siglentU32le(bytes, 0x18C) + siglentU32le(bytes, 0x230);
    var points = siglentU32le(bytes, 0xDD8);
    return (
        siglentAllFlags(bytes, [0x44, 0xE8, 0x18C, 0x230]) &&
        siglentLooksLikeScaled16(bytes, 0xDB8) &&
        siglentLooksLikeScaled16(bytes, 0xDDC) &&
        siglentMinPayloadOk(fileSize, 0x932C, enabled, points, 1)
    );
}

function siglentLooksLikeV01(bytes, fileSize) {
    if (bytes.length < 0xAB8) {
        return false;
    }
    var enabled = siglentU32le(bytes, 0x44) + siglentU32le(bytes, 0xC0) + siglentU32le(bytes, 0x13C) + siglentU32le(bytes, 0x1B8);
    var points = siglentU32le(bytes, 0xAA4);
    return (
        siglentAllFlags(bytes, [0x44, 0xC0, 0x13C, 0x1B8]) &&
        siglentLooksLikeScaled16(bytes, 0xA84) &&
        siglentLooksLikeScaled16(bytes, 0xAA8) &&
        siglentMinPayloadOk(fileSize, 0x8A60, enabled, points, 1)
    );
}

function siglentLooksLikeOldPlatform(bytes, fileSize) {
    if (bytes.length < 0x254) {
        return false;
    }
    var enabled = siglentU32le(bytes, 0x100) + siglentU32le(bytes, 0x104) + siglentU32le(bytes, 0x108) + siglentU32le(bytes, 0x10C);
    if (enabled <= 0 || fileSize <= 0x1470) {
        return false;
    }
    var timeDivIndex = siglentU32le(bytes, 0x248);
    return siglentAllFlags(bytes, [0x100, 0x104, 0x108, 0x10C]) && timeDivIndex <= 32;
}

function detectSiglentRevision(buffer, filename) {
    if (!/\.bin$/i.test(filename || '')) {
        return '';
    }
    var bytes = new Uint8Array(buffer);
    var fileSize = bytes.length;
    if (siglentLooksLikeV6(bytes, fileSize)) {
        return 'v6';
    }
    if (siglentLooksLikeV5(bytes, fileSize)) {
        return 'v5';
    }
    if (siglentLooksLikeV4(bytes, fileSize)) {
        return 'v4';
    }
    if (siglentLooksLikeV3(bytes, fileSize)) {
        return 'v3';
    }
    if (siglentLooksLikeV2(bytes, fileSize)) {
        return 'v2';
    }
    if (siglentLooksLikeV1(bytes, fileSize)) {
        return 'v1';
    }
    if (siglentLooksLikeV02(bytes, fileSize)) {
        return 'v0_2';
    }
    if (siglentLooksLikeV01(bytes, fileSize)) {
        return 'v0_1';
    }
    if (siglentLooksLikeOldPlatform(bytes, fileSize)) {
        return 'old';
    }
    return '';
}

function siglentScaledToSi(node) {
    return node.value * Math.pow(10, 3 * (node.magnitude - 8));
}

// A Siglent "data with unit" struct ends with a seven-word descriptor laid out as
// [type, V_num, V_den, A_num, A_den, s_num, s_den].  Type 0 composes the unit from
// rational powers of volts, amps and seconds; every other type names a unit outright
// (1 dBV, 2 dBA, 3 dB, 4 Vpp, 5 Vdc, 6 dBm, 7 Sa, 8 div, 9 pts, 10 none, 11 degree,
// 12 percent).  Only the few the viewer can label are distinguished.
var SIGLENT_DIRECT_UNITS = { 4: 'V', 5: 'V' };
var SIGLENT_COMPOSED_UNITS = { '1,0,0': 'V', '0,1,0': 'A', '1,1,0': 'W' };

function siglentUnitExponent(numerator, denominator) {
    if (!denominator) {
        return NaN;
    }
    return numerator / denominator;
}

function siglentUnitFromWords(words) {
    if (!words || words.length < 7) {
        return '?';
    }

    var unitType = Number(words[0]);
    if (Object.prototype.hasOwnProperty.call(SIGLENT_DIRECT_UNITS, unitType)) {
        return SIGLENT_DIRECT_UNITS[unitType];
    }
    if (unitType !== 0) {
        return '?';
    }

    var key = [
        siglentUnitExponent(Number(words[1]), Number(words[2])),
        siglentUnitExponent(Number(words[3]), Number(words[4])),
        siglentUnitExponent(Number(words[5]), Number(words[6])),
    ].join(',');
    return SIGLENT_COMPOSED_UNITS[key] || '?';
}

function siglentEstimateVoltPerDiv(vMin, vMax, fallback) {
    if (Number.isFinite(fallback) && fallback > 0) {
        return Math.abs(fallback);
    }
    if (!Number.isFinite(vMin) || !Number.isFinite(vMax) || vMax <= vMin) {
        return 1;
    }
    return Math.max((vMax - vMin) / 8, 1e-3);
}

function siglentDecodeUnsignedCode(view, index, sampleWidth, littleEndian) {
    var offset = index * sampleWidth;
    if (sampleWidth === 1) {
        return view.getUint8(offset);
    }
    if (sampleWidth === 2) {
        return view.getUint16(offset, littleEndian);
    }
    if (sampleWidth === 4) {
        return view.getUint32(offset, littleEndian);
    }
    throw new Error('Unsupported Siglent sample width: ' + sampleWidth + ' bytes');
}

function siglentRawByteFromCode(code, sampleWidth) {
    if (sampleWidth === 1) {
        return code & 0xFF;
    }
    if (sampleWidth === 2) {
        return (code >>> 8) & 0xFF;
    }
    return (code >>> 24) & 0xFF;
}

function describeTriggerBlock(triggerInfo, indent) {
    var s = '';
    if (triggerInfo.mode) {
        s += indent + 'Mode     = ' + triggerInfo.mode + '\n';
    }
    if (triggerInfo.source) {
        s += indent + 'Source   = ' + triggerInfo.source + '\n';
    }
    if (typeof triggerInfo.level === 'number') {
        s += indent + 'Level    = ' + engineeringString(triggerInfo.level, 2) + 'V\n';
    }
    if (triggerInfo.sweep) {
        s += indent + 'Sweep    = ' + triggerInfo.sweep + '\n';
    }
    if (triggerInfo.coupling) {
        s += indent + 'Coupling = ' + triggerInfo.coupling + '\n';
    }
    return s;
}

function derivedLevels(result) {
    var source = result.triggerInfo && result.triggerInfo.source ? result.triggerInfo.source : '';
    var sourceChannelNumber = { CH1: 1, CH2: 2, CH3: 3, CH4: 4 }[source];
    var knownNonAnalog = Boolean(source) && !sourceChannelNumber;
    var levels = [];

    if (knownNonAnalog) {
        return levels;
    }

    result.channels.forEach(function(ch) {
        if (ch.kind === 'digital') {
            return;
        }
        if (sourceChannelNumber && ch.channelNumber !== sourceChannelNumber) {
            return;
        }
        if (!ch.times || !ch.volts || !ch.times.length || !ch.volts.length) {
            return;
        }
        var bestIndex = 0;
        var bestAbs = Math.abs(ch.times[0]);
        for (var i = 1; i < ch.times.length; i++) {
            var here = Math.abs(ch.times[i]);
            if (here < bestAbs) {
                bestAbs = here;
                bestIndex = i;
            }
        }
        levels.push({ channelNumber: ch.channelNumber, value: ch.volts[bestIndex] });
    });

    levels.sort(function(a, b) {
        return a.channelNumber - b.channelNumber;
    });
    return levels;
}

function summarizeChannelVoltages(ch, bounds) {
    var points = 0;
    var vMin = Infinity;
    var vMax = -Infinity;
    var sum = 0;
    var sumSquares = 0;
    var useBounds = bounds && graphBoundsAreUsable(bounds);

    for (var i = 0; i < ch.volts.length; i++) {
        var t = ch.times[i];
        var v = ch.volts[i];
        if (!Number.isFinite(t) || !Number.isFinite(v)) {
            continue;
        }
        if (useBounds && (t < bounds.tMin || t > bounds.tMax)) {
            continue;
        }

        points++;
        if (v < vMin) {
            vMin = v;
        }
        if (v > vMax) {
            vMax = v;
        }
        sum += v;
        sumSquares += v * v;
    }

    if (!points) {
        return {
            points: 0,
            vMin: NaN,
            vMax: NaN,
            vAve: NaN,
            vRms: NaN,
        };
    }

    return {
        points: points,
        vMin: vMin,
        vMax: vMax,
        vAve: sum / points,
        vRms: Math.sqrt(sumSquares / points),
    };
}

function formatChannelVoltageStat(value) {
    if (!Number.isFinite(value)) {
        return '       n/a';
    }
    return engineeringString(value, 2).padStart(10, ' ') + 'V';
}

function channelListLabel(ch) {
    if (ch && ch.infoLabel) {
        return ch.infoLabel;
    }
    return String(ch.channelNumber);
}

function channelHeadingLabel(ch) {
    return channelListLabel(ch);
}

function channelInfoText(ch, stats) {
    var channelStats = stats || summarizeChannelVoltages(ch, null);
    var s = '     Channel ' + channelHeadingLabel(ch) + ':\n';
    s += '         Coupling = ' + String(ch.coupling || 'unknown').padStart(8, ' ') + '\n';
    s += '            Scale = ' + engineeringString(ch.voltPerDiv, 2).padStart(10, ' ') + 'V/div\n';
    s += '           Offset = ' + engineeringString(ch.voltOffset, 2).padStart(10, ' ') + 'V\n';
    s += '            Probe = ' + String(ch.probeValue).padStart(7, ' ') + 'X\n';
    s += '         Inverted = ' + titleBool(ch.inverted).padStart(8, ' ') + '\n\n';
    s += '        Time Base = ' + engineeringString(ch.timeScale, 3).padStart(10, ' ') + 's/div\n';
    s += '           Offset = ' + engineeringString(ch.timeOffset, 3).padStart(10, ' ') + 's\n';
    s += '            Delta = ' + engineeringString(ch.secondsPerPoint, 3).padStart(10, ' ') + 's/point\n';
    s += '           Points = ' + String(channelStats.points).padStart(8, ' ') + '\n';
    s += '\n';
    s += '             Vmin = ' + formatChannelVoltageStat(channelStats.vMin) + '\n';
    s += '             Vmax = ' + formatChannelVoltageStat(channelStats.vMax) + '\n';
    s += '             Vave = ' + formatChannelVoltageStat(channelStats.vAve) + '\n';
    s += '             Vrms = ' + formatChannelVoltageStat(channelStats.vRms) + '\n';
    if (ch.logicMapping) {
        s += '         Mapping = ' + ch.logicMapping + '\n';
    }
    if (ch.observedLabels && ch.observedLabels.length) {
        s += '        Observed = [' + ch.observedLabels.join(', ') + ']\n';
    }

    return s;
}

function buildInfoHeaderText(result, filename, includeSerial) {
    var showSerial = includeSerial !== false;
    var s = '    General:\n';
    s += '        Filename     = ' + filename + '\n';
    s += '        Scope        = ' + (result.fileModel || result.format) + '\n';
    s += '        Parser Model = ' + (result.parserModel || 'browser') + '\n';
    if (showSerial && result.serialNumber) {
        s += '        Serial Number = ' + result.serialNumber + '\n';
    }
    s += '        Firmware     = ' + (result.firmware || 'unknown') + '\n';
    s += '        Channels     = [' + result.channels.map(function(ch) {
        return channelListLabel(ch);
    }).join(', ') + ']\n\n';

    if (result.iqInfo && Object.keys(result.iqInfo).length) {
        var iqFields = [
            ['IQ_centerFrequency', 'Center Freq', 'Hz'],
            ['IQ_span', 'Span', 'Hz'],
            ['IQ_rbw', 'RBW', 'Hz'],
            ['IQ_sampleRate', 'Sample Rate', 'Hz'],
            ['IQ_fftLength', 'FFT Length', ''],
            ['IQ_windowType', 'Window', ''],
        ];
        s += '    IQ:\n';
        for (var iqi = 0; iqi < iqFields.length; iqi++) {
            var key = iqFields[iqi][0];
            if (!Object.prototype.hasOwnProperty.call(result.iqInfo, key)) {
                continue;
            }
            var value = result.iqInfo[key];
            var shown = (iqFields[iqi][2] && typeof value === 'number')
                ? fmtSI(value, iqFields[iqi][2])
                : String(value);
            s += '        ' + (iqFields[iqi][1] + '             ').slice(0, 13) + '= ' + shown + '\n';
        }
        s += '\n';
    }

    var levels = derivedLevels(result);
    if (result.triggerInfo || levels.length) {
        s += '    Trigger:\n';
        if (result.triggerInfo) {
            if (result.triggerInfo.mode === 'alt') {
                s += '        Mode     = alt\n';
                if (result.triggerInfo.trigger1) {
                    s += '\n        Trigger 1:\n';
                    s += describeTriggerBlock(result.triggerInfo.trigger1, '            ');
                }
                if (result.triggerInfo.trigger2) {
                    s += '\n        Trigger 2:\n';
                    s += describeTriggerBlock(result.triggerInfo.trigger2, '            ');
                }
            } else {
                s += describeTriggerBlock(result.triggerInfo, '        ');
            }
        }

        var source = result.triggerInfo && result.triggerInfo.source ? result.triggerInfo.source : '';
        var showChannelLabel = !{ CH1: 1, CH2: 1, CH3: 1, CH4: 1 }[source];
        levels.forEach(function(level) {
            var label = showChannelLabel ? 'Derived Level (CH' + level.channelNumber + ')' : 'Derived Level    ';
            s += '        ' + label + ' = ' + engineeringString(level.value, 2) + 'V\n';
        });
        s += '\n';
    }

    return s;
}

function buildInfoText(result, filename) {
    var s = buildInfoHeaderText(result, filename);

    result.channels.forEach(function(ch) {
        s += channelInfoText(ch);
        s += '\n';
    });
    return s;
}

function toU8(buf) {
    if (!buf) {
        return null;
    }
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
}

function sliceArrayBuffer(bytes) {
    var view = toU8(bytes);
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

function bytesToAscii(bytes) {
    var view = toU8(bytes);
    var text = '';
    for (var i = 0; i < view.length; i++) {
        text += String.fromCharCode(view[i]);
    }
    return text;
}

function decodeUtf8Bytes(bytes) {
    var view = toU8(bytes);
    if (typeof TextDecoder !== 'undefined') {
        return new TextDecoder('utf-8').decode(view);
    }
    return bytesToAscii(view);
}

function encodeUtf8Text(text) {
    if (typeof TextEncoder !== 'undefined') {
        return new TextEncoder().encode(String(text));
    }
    var ascii = String(text);
    var out = new Uint8Array(ascii.length);
    for (var i = 0; i < ascii.length; i++) {
        out[i] = ascii.charCodeAt(i) & 0xff;
    }
    return out;
}

var CRC32_TABLE = (function() {
    var table = new Uint32Array(256);
    for (var i = 0; i < 256; i++) {
        var crc = i;
        for (var bit = 0; bit < 8; bit++) {
            crc = (crc & 1) ? (0xedb88320 ^ (crc >>> 1)) : (crc >>> 1);
        }
        table[i] = crc >>> 0;
    }
    return table;
})();

function crc32(bytes) {
    var view = toU8(bytes) || new Uint8Array(0);
    var crc = 0xffffffff;
    for (var i = 0; i < view.length; i++) {
        crc = CRC32_TABLE[(crc ^ view[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function concatUint8Arrays(parts) {
    var total = 0;
    for (var i = 0; i < parts.length; i++) {
        total += parts[i].length;
    }
    var out = new Uint8Array(total);
    var offset = 0;
    for (var j = 0; j < parts.length; j++) {
        out.set(parts[j], offset);
        offset += parts[j].length;
    }
    return out;
}

function writeUint16LE(view, offset, value) {
    view.setUint16(offset, value & 0xffff, true);
}

function writeUint32LE(view, offset, value) {
    view.setUint32(offset, value >>> 0, true);
}

function buildStoredZipArchive(entries) {
    var normalized = entries.map(function(entry) {
        var nameBytes = encodeUtf8Text(entry.name);
        var dataBytes = toU8(entry.data) || new Uint8Array(0);
        return {
            name: entry.name,
            nameBytes: nameBytes,
            data: dataBytes,
            crc: crc32(dataBytes),
        };
    });
    var localParts = [];
    var centralParts = [];
    var offset = 0;
    for (var i = 0; i < normalized.length; i++) {
        var entry = normalized[i];
        var localHeader = new Uint8Array(30 + entry.nameBytes.length);
        var localView = new DataView(localHeader.buffer);
        writeUint32LE(localView, 0, 0x04034b50);
        writeUint16LE(localView, 4, 20);
        writeUint16LE(localView, 6, 0);
        writeUint16LE(localView, 8, 0);
        writeUint16LE(localView, 10, 0);
        writeUint16LE(localView, 12, 0);
        writeUint32LE(localView, 14, entry.crc);
        writeUint32LE(localView, 18, entry.data.length);
        writeUint32LE(localView, 22, entry.data.length);
        writeUint16LE(localView, 26, entry.nameBytes.length);
        writeUint16LE(localView, 28, 0);
        localHeader.set(entry.nameBytes, 30);
        localParts.push(localHeader, entry.data);

        var centralHeader = new Uint8Array(46 + entry.nameBytes.length);
        var centralView = new DataView(centralHeader.buffer);
        writeUint32LE(centralView, 0, 0x02014b50);
        writeUint16LE(centralView, 4, 20);
        writeUint16LE(centralView, 6, 20);
        writeUint16LE(centralView, 8, 0);
        writeUint16LE(centralView, 10, 0);
        writeUint16LE(centralView, 12, 0);
        writeUint16LE(centralView, 14, 0);
        writeUint32LE(centralView, 16, entry.crc);
        writeUint32LE(centralView, 20, entry.data.length);
        writeUint32LE(centralView, 24, entry.data.length);
        writeUint16LE(centralView, 28, entry.nameBytes.length);
        writeUint16LE(centralView, 30, 0);
        writeUint16LE(centralView, 32, 0);
        writeUint16LE(centralView, 34, 0);
        writeUint16LE(centralView, 36, 0);
        writeUint32LE(centralView, 38, 0);
        writeUint32LE(centralView, 42, offset);
        centralHeader.set(entry.nameBytes, 46);
        centralParts.push(centralHeader);

        offset += localHeader.length + entry.data.length;
    }

    var centralDirectory = concatUint8Arrays(centralParts);
    var end = new Uint8Array(22);
    var endView = new DataView(end.buffer);
    writeUint32LE(endView, 0, 0x06054b50);
    writeUint16LE(endView, 4, 0);
    writeUint16LE(endView, 6, 0);
    writeUint16LE(endView, 8, normalized.length);
    writeUint16LE(endView, 10, normalized.length);
    writeUint32LE(endView, 12, centralDirectory.length);
    writeUint32LE(endView, 16, offset);
    writeUint16LE(endView, 20, 0);

    return concatUint8Arrays(localParts.concat([centralDirectory, end]));
}

function lowerFilename(name) {
    return String(name || '').toLowerCase();
}

function buildSelectedFileMap(files) {
    var map = {};
    for (var i = 0; i < files.length; i++) {
        map[lowerFilename(files[i].name)] = files[i];
    }
    return map;
}

function shouldSkipRohdeSchwarzPayload(file, fileMap) {
    var name = lowerFilename(file && file.name);
    if (!/\.wfm\.bin$/i.test(name)) {
        return false;
    }
    var metadataName = name.replace(/\.wfm\.bin$/i, '.bin');
    return Object.prototype.hasOwnProperty.call(fileMap, metadataName);
}

function rohdeSchwarzPayloadLookupName(metadataName) {
    return lowerFilename(metadataName).replace(/\.bin$/i, '.wfm.bin');
}

function looksLikeRohdeSchwarzMetadata(buffer, filename) {
    if (!/\.bin$/i.test(filename || '') || /\.wfm\.bin$/i.test(filename || '')) {
        return false;
    }
    var headBytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 8192));
    var head = decodeUtf8Bytes(headBytes).replace(/^\uFEFF/, '');
    return head.indexOf('<?xml') === 0 && head.indexOf('<Database') >= 0 && head.indexOf('SaveItemType="Data"') >= 0;
}

function readBrowserFileAsArrayBuffer(file) {
    if (file && typeof file.arrayBuffer === 'function') {
        return file.arrayBuffer();
    }
    return new Promise(function(resolve, reject) {
        var reader = new FileReader();
        reader.onload = function(e) {
            resolve(e.target.result);
        };
        reader.onerror = function() {
            reject(new Error('Could not read ' + (file && file.name ? file.name : 'the selected file') + '.'));
        };
        reader.readAsArrayBuffer(file);
    });
}

async function maybeInflateDeflate(bytes, expectedLength) {
    var view = toU8(bytes);
    if (!view || !view.length) {
        return new Uint8Array(0);
    }
    if (view.length === expectedLength) {
        return view;
    }
    if (typeof DecompressionStream === 'undefined') {
        throw new Error('This browser cannot decompress DHO .wfm metadata blocks.');
    }

    try {
        var inflated = await new Response(
            new Blob([view]).stream().pipeThrough(new DecompressionStream('deflate'))
        ).arrayBuffer();
        return new Uint8Array(inflated);
    } catch (err) {
        throw new Error('Could not decompress DHO .wfm metadata block.');
    }
}

function parseDhoPayload(ctor, content) {
    return new ctor(new KaitaiStream(sliceArrayBuffer(content)), null, null);
}

async function parseDhoBlocks(buffer) {
    var parsed = new RigolDho8001000Wfm.RigolDho8001000Wfm(new KaitaiStream(buffer), null, null);
    var blocks = [];
    var offset = DHO_FILE_HEADER_SIZE;

    for (var i = 0; i < parsed.blocks.length; i++) {
        var block = parsed.blocks[i];
        if (block.isTerminator) {
            break;
        }
        var rawContent = toU8(block.contentRaw).slice(0, block.compSize);
        var content = await maybeInflateDeflate(rawContent, block.decompSize);
        blocks.push({ block: block, content: content, offset: offset });
        offset += DHO_BLOCK_HEADER_SIZE + block.lenContentRaw;
    }

    return { blocks: blocks, blocksEnd: offset };
}

function extractDhoVoltCalibration(blocks) {
    var blockTypes = RigolDho8001000Wfm.RigolDho8001000Wfm.BlockTypeEnum;
    var isDho800 = blocks.some(function(entry) {
        return entry.block.blockType === blockTypes.DHO800_CHANNEL_PARAMS &&
            entry.block.blockId >= 1 && entry.block.blockId <= 4;
    });
    var cal = {};
    var settingsCenter = null;
    var scale1 = null;

    if (isDho800) {
        blocks.forEach(function(entry) {
            if (entry.block.blockType === blockTypes.DHO800_CHANNEL_PARAMS &&
                entry.block.blockId >= 1 && entry.block.blockId <= 4) {
                var params = parseDhoPayload(RigolDho8001000Wfm.RigolDho8001000Wfm.Dho800ChannelParams, entry.content);
                cal[entry.block.blockId] = {
                    scale: params.scale,
                    vCenter: params.vCenter,
                    offset: params.offset,
                };
            }
        });
        return { isDho800: true, calibration: cal };
    }

    blocks.forEach(function(entry) {
        if (entry.block.blockType === blockTypes.CHANNEL_PARAMS &&
            entry.block.blockId >= 1 && entry.block.blockId <= 4) {
            var params = parseDhoPayload(RigolDho8001000Wfm.RigolDho8001000Wfm.Dho1000ChannelParams, entry.content);
            cal[entry.block.blockId] = {
                scale: params.scale,
                vCenter: params.vCenter,
                offset: params.offset,
            };
            if (entry.block.blockId === 1) {
                scale1 = params.scale;
            }
        } else if (entry.block.blockType === blockTypes.SETTINGS) {
            settingsCenter = parseDhoPayload(RigolDho8001000Wfm.RigolDho8001000Wfm.SettingsBlock, entry.content).vCenter;
        }
    });

    if (!Object.keys(cal).length && scale1 !== null && settingsCenter !== null) {
        cal[1] = {
            scale: scale1,
            vCenter: settingsCenter,
            offset: -settingsCenter - scale1 * DHO_ADC_MIDPOINT,
        };
    }

    return { isDho800: false, calibration: cal };
}

// The header starts with the total number of samples, and the low byte of a total
// like 4,000,000 is zero.  The points per channel are stored twice, so they show
// how many of the zeros before `first` belong to the header.
function dhoDataSectionStart(dv, first, blocksEnd) {
    for (var start = first; start > first - 4 && start >= blocksEnd; start -= 1) {
        var total = dv.getUint32(start, true) + dv.getUint32(start + 4, true) * 4294967296;
        var nPts = dv.getUint32(start + 24, true);
        var nChannels = Math.round(total / nPts);
        if (nPts > 0 && nPts === dv.getUint32(start + 28, true) && nChannels >= 1 && nChannels <= 4) {
            return start;
        }
    }
    return first;
}

function findDhoDataSection(buffer, blocksEnd, isDho800) {
    var bytes = new Uint8Array(buffer);
    var dv = new DataView(buffer);
    var offset = blocksEnd;

    while (offset < bytes.length && bytes[offset] === 0) {
        offset += 1;
    }
    if (offset + 40 >= bytes.length) {
        return null;
    }
    offset = dhoDataSectionStart(dv, offset, blocksEnd);

    var nPtsU64 = dv.getUint32(offset, true) + dv.getUint32(offset + 4, true) * 4294967296;
    var totalPts;
    if (isDho800) {
        if (nPtsU64 === 0 || nPtsU64 > 2000000000) {
            return null;
        }
        totalPts = nPtsU64;
    } else {
        if (nPtsU64 <= 64 || nPtsU64 > 2000000000) {
            return null;
        }
        totalPts = nPtsU64 - 64;
    }

    var nPtsHint = dv.getUint32(offset + 24, true);
    var nPtsPerChannel;
    var nChannels;
    if (nPtsHint > 0 && totalPts % nPtsHint === 0) {
        nPtsPerChannel = nPtsHint;
        nChannels = totalPts / nPtsHint;
    } else {
        nPtsPerChannel = totalPts;
        nChannels = 1;
    }

    if (nPtsPerChannel === 0 || nChannels <= 0 || nChannels > 4) {
        return null;
    }

    var xIncrementNs = dv.getUint32(offset + 16, true);
    if (xIncrementNs === 0 || xIncrementNs > 1000000000) {
        xIncrementNs = 1;
    }

    var xIncrement = xIncrementNs * (isDho800 ? DHO_X_INCREMENT_SCALE_DHO800 : DHO_X_INCREMENT_SCALE);
    return {
        nPts: nPtsPerChannel,
        nChannels: nChannels,
        xOrigin: -(nPtsPerChannel / 2) * xIncrement,
        xIncrement: xIncrement,
        dataStart: offset + 40,
    };
}

function parseDhoModel(blocks, fallback) {
    for (var i = 0; i < blocks.length; i++) {
        var text = bytesToAscii(blocks[i].content);
        for (var p = 0; p < 2; p++) {
            var prefix = p === 0 ? 'DHO' : 'MSO';
            var idx = text.indexOf(prefix);
            if (idx < 0) {
                continue;
            }
            var model = '';
            for (var j = idx; j < Math.min(text.length, idx + 20); j++) {
                var ch = text.charAt(j);
                if (!ch || ch === '\u0000') {
                    break;
                }
                model += ch;
            }
            if (model.length >= 3) {
                return model;
            }
        }
    }
    return fallback;
}

async function detectAndParse(buffer, filename, fileMap) {
    var b = new Uint8Array(buffer);
    var fsize = buffer.byteLength;

    if (b.length < 4) {
        throw new Error('File too short to detect model.');
    }

    var b0 = b[0];
    var b1 = b[1];
    var b2 = b[2];
    var b3 = b[3];

    function u32le(off) {
        return (b[off] | b[off + 1] << 8 | b[off + 2] << 16 | b[off + 3] << 24) >>> 0;
    }

    function asciiStr(off, maxLen) {
        var s = '';
        for (var i = 0; i < maxLen && b[off + i]; i++) {
            s += String.fromCharCode(b[off + i]);
        }
        return s;
    }

    if (b0 === 0xA5 && b1 === 0xA5 && b2 === 0xA4 && b3 === 0x01) {
        return parseB(buffer);
    }
    if (b0 === 0xA1 && b1 === 0xA5 && b2 === 0x00 && b3 === 0x00) {
        return parseC(buffer);
    }
    if (b0 === 0x01 && b1 === 0xFF && b2 === 0xFF && b3 === 0xFF) {
        return parseZ(buffer);
    }

    if (
        b0 === 0x02 &&
        b1 === 0x00 &&
        b2 === 0x00 &&
        b3 === 0x00 &&
        /\.wfm$/i.test(filename || '')
    ) {
        return parseDhoWfm(buffer);
    }

    var magicStr = String.fromCharCode(b0, b1, b2, b3);

    if (magicStr === 'RG03') {
        return parseDhoBin(buffer);
    }

    if (magicStr.substring(0, 2) === 'AG') {
        var agVersion = magicStr.substring(2, 4);
        if (agVersion === '01' || agVersion === '03' || agVersion === '10') {
            return parseAgilentBin(buffer);
        }
    }

    var siglentRevision = detectSiglentRevision(buffer, filename);
    if (siglentRevision) {
        return parseSiglentBin(buffer, siglentRevision);
    }

    if (looksLikeRohdeSchwarzMetadata(buffer, filename)) {
        return parseRohdeSchwarzBin(buffer, filename, fileMap);
    }

    if (magicStr === 'RG01') {
        return u32le(12) === 128 ? parseBin70008000(buffer) : parseBin5000(buffer);
    }

    if (b0 === 0xA5 && b1 === 0xA5 && b2 === 0x38 && b3 === 0x00) {
        var modelStr = asciiStr(4, 20);
        if (modelStr.indexOf('DS4') === 0 || modelStr.indexOf('MSO4') === 0) {
            return parse4000(buffer);
        }
        if (modelStr.indexOf('DS6') === 0 || modelStr.indexOf('MSO6') === 0) {
            return parse6000(buffer);
        }
        return parse2000(buffer);
    }

    if (b0 === 0xA5 && b1 === 0xA5 && b2 === 0x00 && b3 === 0x00) {
        try {
            var pts = u32le(28);
            var ch1en = b[49] !== 0;
            var ch2en = b[73] !== 0;
            var nch = (ch1en ? 1 : 0) + (ch2en ? 1 : 0);
            if (pts > 0 && nch > 0) {
                if (fsize === 256 + nch * pts) {
                    return parseC(buffer);
                }
                if (fsize === 272 + nch * pts) {
                    return parseC(buffer);
                }
                if (fsize === 276 + nch * pts) {
                    return parseE(buffer);
                }
            }
        } catch (_) {
            // fall back to the DS1000E parser below
        }
        return parseE(buffer);
    }

    if (looksLikeTekWfm(b)) {
        return parseTek(buffer);
    }

    // Tektronix .isf: ASCII text header containing ":CURV" somewhere in first 512 bytes
    // (both ":CURV #" and ":CURVE #" share this prefix)
    var isfMagic = [0x3A, 0x43, 0x55, 0x52, 0x56]; // ":CURV"
    for (var ii = 0; ii <= Math.min(507, b.length - 5); ii++) {
        var isfMatch = true;
        for (var ij = 0; ij < 5; ij++) {
            if (b[ii + ij] !== isfMagic[ij]) { isfMatch = false; break; }
        }
        if (isfMatch) { return parseIsf(buffer); }
    }

    // LeCroy .trc: "WAVEDESC" ASCII somewhere in the file.
    // Some files include a longer SCPI / transport prefix before WAVEDESC.
    var wavDesc = [0x57, 0x41, 0x56, 0x45, 0x44, 0x45, 0x53, 0x43]; // "WAVEDESC"
    var wdOffset = -1;
    for (var wi = 0; wi <= b.length - 8; wi++) {
        var match = true;
        for (var wj = 0; wj < 8; wj++) {
            if (b[wi + wj] !== wavDesc[wj]) { match = false; break; }
        }
        if (match && wi + 34 < b.length && (b[wi + 34] === 0 || b[wi + 34] === 1)) {
            wdOffset = wi;
            break;
        }
    }
    if (wdOffset >= 0) {
        return parseLeCroy(buffer, wdOffset);
    }

    if (looksLikeYokogawaHdr(buffer, filename)) {
        return parseYokogawaHdrWvf(buffer, filename, fileMap);
    }

    throw new Error((filename || 'This file') + ' is not a supported file type.');
}

function parseLeCroy(buffer, wavedescOffset) {
    // Slice to WAVEDESC so the parser sees offset 0 = start of WAVEDESC
    var offset = wavedescOffset || 0;
    var payload = buffer.slice(offset);
    var b = new Uint8Array(payload);

    // Byte 34 of WAVEDESC is the low byte of COMM_ORDER: 1 = LOFIRST (LE), 0 = HIFIRST (BE)
    var isLe = b[34] === 1;

    // Bytes 16–31 of WAVEDESC contain the null-terminated template name
    var templateStr = '';
    for (var ti = 0; ti < 16 && b[16 + ti]; ti++) {
        templateStr += String.fromCharCode(b[16 + ti]);
    }
    var isV1 = templateStr.trim() === 'LECROY_1_0';

    var w = isV1
        ? (isLe
            ? new Lecroy10LeTrc.Lecroy10LeTrc(new KaitaiStream(payload), null, null)
            : new Lecroy10BeTrc.Lecroy10BeTrc(new KaitaiStream(payload), null, null))
        : (isLe
            ? new Lecroy23LeTrc.Lecroy23LeTrc(new KaitaiStream(payload), null, null)
            : new Lecroy23BeTrc.Lecroy23BeTrc(new KaitaiStream(payload), null, null));

    var wd = w.wavedesc;
    var n = wd.waveArrayCount;
    var vertGain = wd.verticalGain;
    // LECROY_1_0 uses acqVertOffset; LECROY_2_3 uses verticalOffset
    var vertOffset = isV1 ? wd.acqVertOffset : wd.verticalOffset;
    var horizInterval = wd.horizInterval;
    var horizOffset = wd.horizOffset;
    var maxVal = wd.maxValue;
    var minVal = wd.minValue;
    var is16bit = wd.is16bit;

    // Decode instrument name (null-terminated bytes)
    var instBytes = wd.instrumentName;
    var instName = '';
    for (var i = 0; i < instBytes.length && instBytes[i]; i++) {
        instName += String.fromCharCode(instBytes[i]);
    }
    instName = instName.trim() || 'LeCroy';

    // WAVE_SOURCE: LECROY_1_0 is 1-indexed s2; LECROY_2_3 is 0-indexed IntEnum
    var waveSource = typeof wd.waveSource === 'object' ? wd.waveSource.value : wd.waveSource;
    var slot;
    if (isV1) {
        slot = Math.max(0, Math.min(3, waveSource - 1)); // 1-indexed → 0-based
    } else {
        slot = (waveSource >= 0 && waveSource <= 3) ? waveSource : 0;
    }
    var chName = 'CH' + (slot + 1);

    // Coupling
    var couplingVal = typeof wd.vertCoupling === 'object' ? wd.vertCoupling.value : wd.vertCoupling;
    var couplingMap = { 0: 'DC', 1: 'GND', 2: 'DC', 3: 'GND', 4: 'AC' };
    var coupling = couplingMap[couplingVal] || 'DC';

    var probeAtt = wd.probeAtt || 1.0;

    // Decode ADC samples
    var rawBytes = w.waveArray1;
    var adc = new Float64Array(n);
    if (is16bit) {
        var view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
        for (var j = 0; j < n && j * 2 + 1 < rawBytes.length; j++) {
            adc[j] = view.getInt16(j * 2, isLe);
        }
    } else {
        var adcLen = Math.min(n, rawBytes.length);
        for (var k = 0; k < adcLen; k++) {
            // int8 from uint8
            adc[k] = rawBytes[k] < 128 ? rawBytes[k] : rawBytes[k] - 256;
        }
    }
    if (adc.length > n) {
        adc = adc.subarray(0, n);
    }

    // Calibrate voltage and build time axis
    var times = new Float64Array(n);
    var volts = new Float64Array(n);
    for (var m = 0; m < n; m++) {
        times[m] = horizOffset + m * horizInterval;
        volts[m] = vertGain * adc[m] - vertOffset;
    }

    // max/min_value are ADC counts; convert to volts-per-div
    var voltPerDiv = (maxVal !== minVal) ? (maxVal - minVal) * Math.abs(vertGain) / 8.0 : 1.0;

    // Build proxy raw (uint8) from calibrated volts
    var raw = proxyRawFromCalibrated(volts);

    return {
        format: 'LeCroy TRC',
        fileModel: instName,
        userModel: 'LeCroy',
        parserModel: isV1 ? 'lecroy_1_0' : 'lecroy_2_3',
        firmware: 'unknown',
        triggerInfo: null,
        channels: [{
            name: chName,
            color: CH_COLORS[slot % CH_COLORS.length],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: slot + 1,
            points: n,
            coupling: coupling,
            voltPerDiv: voltPerDiv,
            voltOffset: vertOffset,
            probeValue: probeAtt,
            inverted: false,
            timeScale: n > 0 ? n * horizInterval / 10.0 : 1e-3,
            timeOffset: horizOffset,
            secondsPerPoint: horizInterval,
        }],
    };
}

// Tektronix appends a `tekmeta!` key/value block after the curve buffer.  It is
// the only thing that marks a capture as IQ, and it names the digital lines.
var TEK_IQ_META_KEYS = [
    'IQ_centerFrequency', 'IQ_fftLength', 'IQ_rbw', 'IQ_span', 'IQ_windowType', 'IQ_sampleRate',
];
var TEK_DIGITAL_DATA_TYPE = 6;
var TEK_DIGITAL_LINES = 8;

function looksLikeTekWfm(bytes) {
    // byte_order word at 0 (0x0F0F little-endian, 0xF0F0 big-endian), then the
    // eight-byte version string ":WFM#00n" -- so the magic sits at offset 3,
    // after the colon.  Looking at offset 2 made the viewer reject every
    // instrument-written file as unsupported.
    if (!((bytes[0] === 0x0F && bytes[1] === 0x0F) || (bytes[0] === 0xF0 && bytes[1] === 0xF0))) {
        return false;
    }
    return bytes.length > 6
        && bytes[3] === 0x57 && bytes[4] === 0x46 && bytes[5] === 0x4D && bytes[6] === 0x23;
}

function tekParseTekmeta(bytes, isLe) {
    var marker = [0x74, 0x65, 0x6b, 0x6d, 0x65, 0x74, 0x61, 0x21];  // "tekmeta!"
    var start = -1;
    for (var i = 0; i + marker.length <= bytes.length; i++) {
        var hit = true;
        for (var j = 0; j < marker.length; j++) {
            if (bytes[i + j] !== marker[j]) { hit = false; break; }
        }
        if (hit) { start = i; break; }
    }
    if (start < 0) {
        return {};
    }

    var meta = {};
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var off = start + marker.length;
    try {
        var count = dv.getUint32(off, isLe); off += 4;
        for (var e = 0; e < count; e++) {
            var keySize = dv.getUint32(off, isLe); off += 4;
            var key = '';
            for (var k = 0; k < keySize; k++) { key += String.fromCharCode(bytes[off + k]); }
            off += keySize;
            var tag = bytes[off]; off += 1;
            var value;
            if (tag === 1) {
                var valueSize = dv.getUint32(off, isLe); off += 4;
                value = '';
                for (var v = 0; v < valueSize; v++) { value += String.fromCharCode(bytes[off + v]); }
                off += valueSize;
            } else if (tag === 2) {
                value = dv.getInt32(off, isLe); off += 4;
            } else if (tag === 3) {
                value = dv.getFloat64(off, isLe); off += 8;
            } else if (tag === 4) {
                value = dv.getUint32(off, isLe); off += 4;
            } else {
                break;  // an unknown tag makes every later entry unreadable
            }
            meta[key] = value;
        }
    } catch (err) {
        return meta;  // metadata is optional; a short block is not an error
    }
    return meta;
}

function tekDigitalLineNames(meta) {
    var names = [];
    for (var bit = 0; bit < TEK_DIGITAL_LINES; bit++) {
        if (Object.prototype.hasOwnProperty.call(meta, 'd' + bit)) { names.push('d' + bit); }
    }
    return names;
}

function tekIsDigital(dataType, meta) {
    return dataType === TEK_DIGITAL_DATA_TYPE || tekDigitalLineNames(meta).length > 0;
}

function tekIsIq(meta) {
    for (var i = 0; i < TEK_IQ_META_KEYS.length; i++) {
        if (Object.prototype.hasOwnProperty.call(meta, TEK_IQ_META_KEYS[i])) { return true; }
    }
    return false;
}

function parseTek(buffer) {
    var b = new Uint8Array(buffer);

    // Endianness: bytes 0-1 are 0x0F,0x0F (LE) or 0xF0,0xF0 (BE)
    var isLe = (b[0] === 0x0F && b[1] === 0x0F);

    // Version: byte 2 is ':', then bytes 3-9 hold "WFM#001"/"WFM#002"/"WFM#003"
    var versionStr = '';
    for (var vi = 0; vi < 7 && b[3 + vi]; vi++) {
        versionStr += String.fromCharCode(b[3 + vi]);
    }
    var isV1 = versionStr.trim() === 'WFM#001';

    var stream = new KaitaiStream(buffer);
    var w = isV1
        ? (isLe ? new TektronixWfm001LeWfm.TektronixWfm001LeWfm(stream, null, null)
                : new TektronixWfm001BeWfm.TektronixWfm001BeWfm(stream, null, null))
        : (isLe ? new TektronixWfm002LeWfm.TektronixWfm002LeWfm(stream, null, null)
                : new TektronixWfm002BeWfm.TektronixWfm002BeWfm(stream, null, null));

    var sfi = w.staticFileInfo;
    var hdr = w.wfmHeader;
    var exp1 = hdr.expDim1;
    var imp1 = hdr.impDim1;
    var curveObj = hdr.curve;

    // Waveform label → model identifier
    var labelBytes = sfi.waveformLabel;
    var label = '';
    for (var li = 0; li < labelBytes.length && labelBytes[li]; li++) {
        label += String.fromCharCode(labelBytes[li]);
    }
    label = label.trim() || 'Tektronix';

    // Number of valid samples
    var nPts = curveObj.numValidSamples;
    if (nPts <= 0) {
        nPts = imp1.dimSize;
    }

    // Curve buffer and data slice.  A FastFrame capture lays every frame end to
    // end here; the viewer shows the first, matching wfmconvert's default.
    var curveBuffer = w.curveBuffer;
    var frameCount = (!isV1 && w.nFrames) ? w.nFrames : 1;
    var dataStart = curveObj.dataStartOffset;
    var dataEnd = curveObj.postchargeStartOffset;
    var bytesPerPoint = sfi.numBytesPerPoint || 2;
    if (dataEnd <= dataStart) {
        dataEnd = dataStart + nPts * bytesPerPoint;
    }
    var rawSlice = curveBuffer.slice(dataStart, dataEnd);

    var tekMeta = tekParseTekmeta(b, isLe);
    var tekDataType = typeof hdr.dataType === 'object' ? hdr.dataType.value : hdr.dataType;

    var tScaleEarly = imp1.dimScale;
    var tOriginEarly = imp1.dimOffset;

    if (tekIsDigital(tekDataType, tekMeta)) {
        // Packed logic lines, not volts: each byte holds one sample of every
        // line, bit 0 first.
        var lineNames = tekDigitalLineNames(tekMeta);
        if (!lineNames.length) {
            lineNames = [];
            for (var dn = 0; dn < TEK_DIGITAL_LINES; dn++) { lineNames.push('d' + dn); }
        }
        var digitalPoints = rawSlice.length;
        var digitalTimes = new Float64Array(digitalPoints);
        for (var dt = 0; dt < digitalPoints; dt++) {
            digitalTimes[dt] = tOriginEarly + dt * tScaleEarly;
        }
        var digitalChannels = [];
        for (var lb = 0; lb < lineNames.length; lb++) {
            var lineVolts = new Float64Array(digitalPoints);
            var lineRaw = new Uint8Array(digitalPoints);
            for (var ds = 0; ds < digitalPoints; ds++) {
                var bit = (rawSlice[ds] >> lb) & 1;
                lineVolts[ds] = bit;
                lineRaw[ds] = bit;
            }
            digitalChannels.push({
                name: lineNames[lb],
                infoLabel: lineNames[lb],
                kind: 'digital',
                color: CH_COLORS[lb % CH_COLORS.length],
                times: digitalTimes,
                volts: lineVolts,
                raw: lineRaw,
                channelNumber: lb,
                points: digitalPoints,
                coupling: 'DIGITAL',
                voltPerDiv: 0.25,
                voltOffset: 0,
                probeValue: 1,
                inverted: false,
                timeScale: digitalPoints > 0 ? digitalPoints * tScaleEarly / 10 : 1e-3,
                timeOffset: tOriginEarly,
                secondsPerPoint: tScaleEarly,
            });
        }
        return {
            format: 'Tektronix WFM',
            fileModel: label,
            userModel: 'Tektronix',
            parserModel: isV1 ? 'tek_wfm_001' : 'tek_wfm_002',
            firmware: 'unknown',
            triggerInfo: null,
            channels: digitalChannels,
        };
    }

    // Format code for ADC decoding
    var fmtCode = typeof exp1.format === 'object' ? exp1.format.value : exp1.format;

    // Decode ADC samples using DataView for correct endianness and width
    var dv = new DataView(rawSlice.buffer, rawSlice.byteOffset, rawSlice.byteLength);
    var adc = new Float64Array(nPts);
    for (var ai = 0; ai < nPts; ai++) {
        var val = 0;
        switch (fmtCode) {
            case 0: if (ai * 2 + 1 < rawSlice.length) val = dv.getInt16(ai * 2, isLe); break;   // int16
            case 1: if (ai * 4 + 3 < rawSlice.length) val = dv.getInt32(ai * 4, isLe); break;   // int32
            case 2: if (ai * 4 + 3 < rawSlice.length) val = dv.getUint32(ai * 4, isLe); break;  // uint32
            case 4: if (ai * 4 + 3 < rawSlice.length) val = dv.getFloat32(ai * 4, isLe); break; // fp32
            case 5: if (ai * 8 + 7 < rawSlice.length) val = dv.getFloat64(ai * 8, isLe); break; // fp64
            case 6: if (ai < rawSlice.length) val = rawSlice[ai]; break;                          // uint8
            case 7: if (ai < rawSlice.length) val = rawSlice[ai] < 128 ? rawSlice[ai] : rawSlice[ai] - 256; break; // int8
            default: if (ai * 2 + 1 < rawSlice.length) val = dv.getInt16(ai * 2, isLe); break;
        }
        adc[ai] = val;
    }

    // Calibrate voltage: volts = dimScale * adc + dimOffset
    var dimScale = exp1.dimScale;
    var dimOffset = exp1.dimOffset;
    var volts = new Float64Array(nPts);
    for (var ci = 0; ci < nPts; ci++) {
        volts[ci] = dimScale * adc[ci] + dimOffset;
    }

    // Volt per division from user_scale, or fallback
    var userScale = exp1.userScale;
    var voltPerDiv = (userScale !== 0) ? userScale : Math.abs(dimScale) * 25;

    // Time axis: t[i] = dim_offset + i * dim_scale.  The samples were sliced
    // from dataStartOffset, so index 0 is already the first valid sample and
    // dim_offset already refers to it; adding firstValidSample would count the
    // curve buffer's precharge region twice.
    var tScale = imp1.dimScale;
    var t0 = imp1.dimOffset;
    var times = new Float64Array(nPts);
    for (var ti2 = 0; ti2 < nPts; ti2++) {
        times[ti2] = t0 + ti2 * tScale;
    }

    var raw = proxyRawFromCalibrated(volts);
    var parserModel = isV1 ? 'tek_wfm_001' : 'tek_wfm_002';

    if (tekIsIq(tekMeta)) {
        // Interleaved I/Q: even samples are in phase, odd are quadrature.  One
        // step of imp_dim1.dimScale already covers a pair, so the time axis
        // carries over and only the point count halves.
        var pairs = Math.floor(nPts / 2);
        var iqChannels = [];
        var iqNames = ['I', 'Q'];
        for (var qi = 0; qi < 2; qi++) {
            var qVolts = new Float64Array(pairs);
            var qTimes = new Float64Array(pairs);
            for (var qs = 0; qs < pairs; qs++) {
                qVolts[qs] = volts[qs * 2 + qi];
                qTimes[qs] = t0 + qs * tScale;
            }
            iqChannels.push({
                name: iqNames[qi],
                infoLabel: iqNames[qi],
                color: CH_COLORS[qi % CH_COLORS.length],
                times: qTimes,
                volts: qVolts,
                raw: proxyRawFromCalibrated(qVolts),
                channelNumber: qi + 1,
                points: pairs,
                coupling: 'DC',
                voltPerDiv: voltPerDiv,
                voltOffset: dimOffset,
                probeValue: 1.0,
                inverted: false,
                timeScale: pairs > 0 ? pairs * tScale / 10 : 1e-3,
                timeOffset: t0,
                secondsPerPoint: tScale,
            });
        }
        var iqInfo = {};
        Object.keys(tekMeta).forEach(function(key) {
            if (key.indexOf('IQ_') === 0) { iqInfo[key] = tekMeta[key]; }
        });
        return {
            format: 'Tektronix WFM',
            fileModel: label,
            userModel: 'Tektronix',
            parserModel: parserModel,
            firmware: 'unknown',
            triggerInfo: null,
            iqInfo: iqInfo,
            channels: iqChannels,
        };
    }

    return {
        format: 'Tektronix WFM',
        fileModel: label,
        userModel: 'Tektronix',
        parserModel: parserModel,
        firmware: 'unknown',
        triggerInfo: null,
        channels: [{
            name: 'CH1',
            color: CH_COLORS[0],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: 1,
            points: nPts,
            coupling: 'DC',
            voltPerDiv: voltPerDiv,
            voltOffset: dimOffset,
            probeValue: 1.0,
            inverted: false,
            timeScale: nPts > 0 ? nPts * tScale / 10.0 : 1e-3,
            timeOffset: t0,
            secondsPerPoint: tScale,
        }],
    };
}

function parseIsf(buffer) {
    var w = new TektronixInternalIsf.TektronixInternalIsf(new KaitaiStream(buffer), null, null);
    var headerText = w.headerText;
    var curveData = w.curveData;

    // Parse semicolon-delimited key VALUE pairs; strip optional :WFMP: prefix
    var fields = {};
    var aliases = {
        'BYT_NR': 'byt_nr', 'BYT_N': 'byt_nr',
        'BYT_OR': 'byt_or', 'BYT_O': 'byt_or',
        'NR_PT': 'nr_pt', 'NR_P': 'nr_pt',
        'PT_FMT': 'pt_fmt', 'PT_F': 'pt_fmt',
        'WFID': 'wfid', 'WFI': 'wfid',
        'XINCR': 'xincr', 'XIN': 'xincr',
        'XZERO': 'xzero', 'XZE': 'xzero',
        'PT_OFF': 'pt_off', 'PT_O': 'pt_off',
        'YMULT': 'ymult', 'YMU': 'ymult',
        'YOFF': 'yoff', 'YOF': 'yoff',
        'YZERO': 'yzero', 'YZE': 'yzero',
        'VSCALE': 'vscale',
    };
    var frags = headerText.split(';');
    for (var fi = 0; fi < frags.length; fi++) {
        var frag = frags[fi].trim();
        if (!frag) { continue; }
        // Strip :WORD: SCPI prefix
        frag = frag.replace(/^:[A-Z]+:/, '');
        var sp = frag.indexOf(' ');
        if (sp < 0) { continue; }
        var keyRaw = frag.substring(0, sp).toUpperCase();
        var val = frag.substring(sp + 1).trim().replace(/^"|"$/g, '');
        var canonical = aliases[keyRaw];
        if (canonical !== undefined) { fields[canonical] = val; }
    }

    var bytNr = fields['byt_nr'] ? parseInt(fields['byt_nr']) : 2;
    var bytOr = (fields['byt_or'] || 'MSB').toUpperCase();
    var isBe = (bytOr === 'MSB');
    var nrPt = fields['nr_pt'] ? parseInt(fields['nr_pt']) : 0;
    var ptFmt = (fields['pt_fmt'] || 'Y').toUpperCase();
    var isEnv = (ptFmt === 'ENV');
    var xincr = fields['xincr'] ? parseFloat(fields['xincr']) : 1e-6;
    var xzero = fields['xzero'] ? parseFloat(fields['xzero']) : 0.0;
    var ptOff = fields['pt_off'] ? parseFloat(fields['pt_off']) : 0.0;
    var ymult = fields['ymult'] ? parseFloat(fields['ymult']) : 1.0;
    var yoff  = fields['yoff']  ? parseFloat(fields['yoff'])  : 0.0;
    var yzero = fields['yzero'] ? parseFloat(fields['yzero']) : 0.0;
    var vscale = fields['vscale'] ? parseFloat(fields['vscale']) : 0.0;
    var wfid = fields['wfid'] || '';

    // Drop anything after the samples, such as a trailing newline.  Go by the
    // declared length: a sample can end in the same byte as a newline.
    var declared = /^\d+$/.test(w.byteCountStr) ? parseInt(w.byteCountStr, 10) : nrPt * (bytNr === 1 ? 1 : 2);
    var dataEnd = declared > 0 ? Math.min(declared, curveData.length) : curveData.length;
    while (!(declared > 0) && dataEnd > 0 && (curveData[dataEnd - 1] === 0x0A || curveData[dataEnd - 1] === 0x0D)) {
        dataEnd--;
    }
    var dataBytes = curveData.buffer.slice(curveData.byteOffset, curveData.byteOffset + dataEnd);
    var dv = new DataView(dataBytes);

    // Decode ADC samples (int16 or int8, big- or little-endian)
    var bytesPerSample = (bytNr === 1) ? 1 : 2;
    var totalSamples = Math.floor(dataEnd / bytesPerSample);
    var nPts = isEnv ? Math.floor(totalSamples / 2) : totalSamples;
    if (nrPt > 0 && nPts > nrPt) { nPts = nrPt; }

    var adc = new Float64Array(nPts);
    if (isEnv) {
        // Average of min/max pairs
        for (var ai = 0; ai < nPts; ai++) {
            var vMin, vMax;
            if (bytesPerSample === 2) {
                vMin = dv.getInt16(ai * 4,     !isBe);
                vMax = dv.getInt16(ai * 4 + 2, !isBe);
            } else {
                vMin = dv.getInt8(ai * 2);
                vMax = dv.getInt8(ai * 2 + 1);
            }
            adc[ai] = (vMin + vMax) / 2.0;
        }
    } else {
        for (var ai2 = 0; ai2 < nPts; ai2++) {
            if (bytesPerSample === 2) {
                adc[ai2] = dv.getInt16(ai2 * 2, !isBe);
            } else {
                adc[ai2] = dv.getInt8(ai2);
            }
        }
    }

    // Calibrate: volts = yzero + ymult * (adc - yoff)
    var volts = new Float64Array(nPts);
    for (var ci = 0; ci < nPts; ci++) {
        volts[ci] = yzero + ymult * (adc[ci] - yoff);
    }

    // Time axis
    var tStep = isEnv ? xincr * 2 : xincr;
    var t0 = isEnv ? (xzero + (0 * 2 - ptOff) * xincr) : (xzero - ptOff * xincr);
    var times = new Float64Array(nPts);
    for (var ti3 = 0; ti3 < nPts; ti3++) {
        times[ti3] = t0 + ti3 * tStep;
    }

    // Volts per division
    var voltPerDiv = (vscale !== 0) ? Math.abs(vscale) : (Math.abs(ymult) * 32.0);

    // Instrument label from WFID (first comma-delimited token)
    var commaIdx = wfid.indexOf(',');
    var fileModel = commaIdx >= 0 ? wfid.substring(0, commaIdx).trim() : (wfid || 'Tektronix ISF');

    var raw = proxyRawFromCalibrated(volts);

    return {
        format: 'Tektronix ISF',
        fileModel: fileModel,
        userModel: 'Tektronix ISF',
        parserModel: 'tek_isf',
        firmware: 'unknown',
        triggerInfo: null,
        channels: [{
            name: 'CH1',
            color: CH_COLORS[0],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: 1,
            points: nPts,
            coupling: 'DC',
            voltPerDiv: voltPerDiv,
            voltOffset: 0,
            probeValue: 1.0,
            inverted: false,
            timeScale: nPts > 0 ? nPts * tStep / 10.0 : 1e-3,
            timeOffset: t0,
            secondsPerPoint: tStep,
        }],
    };
}

function parseB(buffer) {
    var w = new Rigol1000bWfm.Rigol1000bWfm(new KaitaiStream(buffer), null, null);
    var h = w.header;
    var channels = [];
    var spp = h.secondsPerPoint;
    var timeScale = 1e-12 * h.timeScale;
    var timeOffset = 1e-12 * h.timeOffset;
    var points = h.points;
    var start = timeOffset - points * spp / 2;
    var rawArrays = [h.ch1, h.ch2, h.ch3, h.ch4];
    for (var ci = 0; ci < 4; ci++) {
        if (!h.ch[ci].enabled) {
            continue;
        }
        var raw = toU8(rawArrays[ci]);
        if (!raw || raw.length === 0) {
            continue;
        }
        var n = raw.length;
        var vScale = h.ch[ci].voltScale;
        var vOff = h.ch[ci].voltOffset + 1.12 * h.ch[ci].voltPerDivision;
        var coupling = 'AC';
        if ((ci === 0 && (h.couplingCh12 & 0xC0) === 0xC0) ||
            (ci === 1 && (h.couplingCh12 & 0x0C) === 0x0C) ||
            (ci === 2 && (h.couplingCh34 & 0xC0) === 0xC0) ||
            (ci === 3 && (h.couplingCh34 & 0x0C) === 0x0C)) {
            coupling = 'DC';
        }
        var times = new Float64Array(n);
        var volts = new Float64Array(n);
        for (var i = 0; i < n; i++) {
            times[i] = start + i * spp;
            volts[i] = vScale * (127 - raw[i]) - vOff;
        }
        channels.push({
            name: 'CH' + (ci + 1),
            color: CH_COLORS[ci],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: ci + 1,
            points: n,
            coupling: coupling,
            voltPerDiv: h.ch[ci].voltPerDivision,
            voltOffset: h.ch[ci].voltOffset,
            probeValue: h.ch[ci].probeValue,
            inverted: h.ch[ci].inverted,
            timeScale: timeScale,
            timeOffset: timeOffset,
            secondsPerPoint: spp,
        });
    }
    return {
        format: 'DS1000B',
        fileModel: 'DS1000B',
        userModel: 'B',
        parserModel: 'wfm1000b',
        firmware: 'unknown',
        triggerInfo: {
            mode: enumName(Rigol1000bWfm.Rigol1000bWfm.TriggerModeEnum, h.triggerMode).toLowerCase(),
            source: enumName(Rigol1000bWfm.Rigol1000bWfm.TriggerSourceEnum, h.triggerSource).toUpperCase(),
        },
        channels: channels,
    };
}

function parseE(buffer) {
    var w = new Rigol1000eWfm.Rigol1000eWfm(new KaitaiStream(buffer), null, null);
    var h = w.header;
    var channels = [];
    function triggerHeaderInfo(th) {
        return {
            mode: enumName(Rigol1000eWfm.Rigol1000eWfm.TriggerModeEnum, th.mode).toLowerCase(),
            source: enumName(Rigol1000eWfm.Rigol1000eWfm.SourceEnum, th.source).toUpperCase(),
            level: th.level,
            sweep: sweepName(th.sweep),
            coupling: triggerCouplingName(th.coupling),
        };
    }
    for (var ci = 0; ci < 2; ci++) {
        var chh = h.ch[ci];
        if (!chh.enabled) {
            continue;
        }
        var raw = toU8(ci === 0 ? w.data.ch1 : w.data.ch2);
        if (!raw || raw.length === 0) {
            continue;
        }
        var n = raw.length;
        var memDepth = ci === 0 ? h.ch1MemoryDepth : h.ch2MemoryDepth;
        var channelTimeOffset = ci === 0 ? h.ch1TimeOffset : h.ch2TimeOffset;
        var channelTimeScale = ci === 0 ? h.ch1TimeScale : h.ch2TimeScale;
        var spp = h.secondsPerPoint;
        var start = channelTimeOffset - memDepth * spp / 2;
        var times = new Float64Array(n);
        var volts = new Float64Array(n);
        for (var i = 0; i < n; i++) {
            times[i] = start + i * spp;
            volts[i] = chh.voltScale * (125 - raw[i]) - chh.voltOffset;
        }
        channels.push({
            name: 'CH' + (ci + 1),
            color: CH_COLORS[ci],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: ci + 1,
            points: n,
            coupling: 'unknown',
            voltPerDiv: chh.voltPerDivision,
            voltOffset: chh.voltOffset,
            probeValue: chh.probeValue,
            inverted: chh.inverted,
            timeScale: channelTimeScale,
            timeOffset: channelTimeOffset,
            secondsPerPoint: spp,
        });
    }
    var triggerMode = enumName(Rigol1000eWfm.Rigol1000eWfm.TriggerModeEnum, h.triggerMode).toLowerCase();
    var triggerInfo = triggerMode === 'alt' ? {
        mode: 'alt',
        trigger1: triggerHeaderInfo(h.trigger1),
        trigger2: triggerHeaderInfo(h.trigger2),
    } : triggerHeaderInfo(h.trigger1);
    if (triggerMode !== 'alt') {
        triggerInfo.mode = triggerMode;
    }
    return {
        format: 'DS1000E',
        fileModel: 'DS1000E',
        userModel: 'E',
        parserModel: 'wfm1000e',
        firmware: 'unknown',
        triggerInfo: triggerInfo,
        channels: channels,
    };
}

function parseC(buffer) {
    var w = new Rigol1000cWfm.Rigol1000cWfm(new KaitaiStream(buffer), null, null);
    var h = w.header;
    var channels = [];
    var spp = h.secondsPerPoint;
    var timeOffset = Number(h.timeOffset) * 1e-12;
    var timeScale = Number(h.timeScale) * 1e-12;
    var n = h.points;
    var halfWin = n * spp / 2;
    var step = n > 1 ? 2 * halfWin / (n - 1) : 0;
    for (var ci = 0; ci < 2; ci++) {
        var chh = h.ch[ci];
        if (!chh.enabled) {
            continue;
        }
        var raw = toU8(ci === 0 ? w.data.ch1 : w.data.ch2);
        if (!raw || raw.length === 0) {
            continue;
        }
        var len = raw.length;
        var times = new Float64Array(len);
        var volts = new Float64Array(len);
        for (var i = 0; i < len; i++) {
            times[i] = timeOffset - halfWin + i * step;
            volts[i] = chh.voltScale * (125 - raw[i]) - chh.voltOffset;
        }
        channels.push({
            name: 'CH' + (ci + 1),
            color: CH_COLORS[ci],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: ci + 1,
            points: len,
            coupling: 'unknown',
            voltPerDiv: chh.voltPerDivision,
            voltOffset: chh.voltOffset,
            probeValue: chh.probeValue,
            inverted: chh.inverted,
            timeScale: timeScale,
            timeOffset: timeOffset,
            secondsPerPoint: spp,
        });
    }
    return {
        format: 'DS1000C',
        fileModel: 'DS1000C',
        userModel: 'C',
        parserModel: 'wfm1000c',
        firmware: 'unknown',
        triggerInfo: {
            mode: enumName(Rigol1000cWfm.Rigol1000cWfm.TriggerModeEnum, h.triggerMode).toLowerCase(),
            source: enumName(Rigol1000cWfm.Rigol1000cWfm.TriggerSourceEnum, h.triggerSource).toUpperCase(),
        },
        channels: channels,
    };
}

function zSliceStride(raw, offset, stride) {
    var count = Math.floor((raw.length - offset + stride - 1) / stride);
    var out = new Uint8Array(Math.max(0, count));
    for (var i = 0, src = offset; i < out.length; i++, src += stride) {
        out[i] = raw[src];
    }
    return out;
}

function zLooksLikeSingleBitLogic(values) {
    if (!values.length) {
        return false;
    }

    var seen = new Uint8Array(256);
    var uniqueCount = 0;
    for (var i = 0; i < values.length; i++) {
        var value = values[i];
        if (!seen[value]) {
            seen[value] = 1;
            uniqueCount += 1;
            if (uniqueCount > 8) {
                return false;
            }
            if (value !== 0 && (value & (value - 1)) !== 0) {
                return false;
            }
        }
    }

    return true;
}

function zSplitRawPayload(raw, analogChannels) {
    if (analogChannels === 0 && raw.length % 2 === 0) {
        var logicA = zSliceStride(raw, 0, 2);
        var logicB = zSliceStride(raw, 1, 2);
        if (zLooksLikeSingleBitLogic(logicA) && zLooksLikeSingleBitLogic(logicB)) {
            return {
                analogLanes: [],
                logicLanes: [logicA, logicB],
                inferredStride: 2,
                usesLogicLayout: true,
            };
        }
    }

    if (analogChannels === 1 && raw.length % 4 === 0) {
        var lanes = [];
        for (var laneIndex = 0; laneIndex < 4; laneIndex++) {
            lanes.push(zSliceStride(raw, laneIndex, 4));
        }
        if (zLooksLikeSingleBitLogic(lanes[0]) && zLooksLikeSingleBitLogic(lanes[2])) {
            return {
                analogLanes: [lanes[1]],
                logicLanes: [lanes[0], lanes[2]],
                inferredStride: 4,
                usesLogicLayout: true,
            };
        }
    }

    return {
        analogLanes: [],
        logicLanes: [],
        inferredStride: Math.max(analogChannels, 1),
        usesLogicLayout: false,
    };
}

function zActiveBits(values) {
    var mask = 0;
    var bits = [];
    for (var i = 0; i < values.length; i++) {
        mask |= values[i];
    }
    for (var bit = 0; bit < 8; bit++) {
        if (mask & (1 << bit)) {
            bits.push(bit);
        }
    }
    return bits;
}

function zBitTrace(values, bit) {
    var volts = new Float64Array(values.length);
    var raw = new Uint8Array(values.length);
    for (var i = 0; i < values.length; i++) {
        var level = (values[i] >> bit) & 1;
        volts[i] = level;
        raw[i] = level ? 255 : 0;
    }
    return { volts: volts, raw: raw };
}

function zLaneAgreement(valuesA, valuesB) {
    if (!valuesA.length || !valuesB.length) {
        return 0;
    }
    var count = Math.min(valuesA.length, valuesB.length);
    var matches = 0;
    for (var i = 0; i < count; i++) {
        if (valuesA[i] === valuesB[i]) {
            matches += 1;
        }
    }
    return matches / count;
}

function zTransitionPositions(values) {
    var positions = [];
    for (var i = 0; i + 1 < values.length; i++) {
        if (values[i + 1] !== values[i]) {
            positions.push(i);
        }
    }
    return positions;
}

function zLooksLikeMirroredLowByte(valuesA, valuesB) {
    var bitsA = zActiveBits(valuesA);
    var bitsB = zActiveBits(valuesB);
    if (!bitsA.length || bitsA.length !== bitsB.length) {
        return false;
    }
    for (var i = 0; i < bitsA.length; i++) {
        if (bitsA[i] !== bitsB[i]) {
            return false;
        }
    }

    if (zLaneAgreement(valuesA, valuesB) < 0.9999) {
        return false;
    }

    var transitionsA = zTransitionPositions(valuesA);
    var transitionsB = zTransitionPositions(valuesB);
    if (!transitionsA.length || transitionsA.length !== transitionsB.length) {
        return false;
    }

    var maxDelta = 0;
    var totalDelta = 0;
    for (var j = 0; j < transitionsA.length; j++) {
        var delta = Math.abs(transitionsA[j] - transitionsB[j]);
        if (delta > maxDelta) {
            maxDelta = delta;
        }
        totalDelta += delta;
    }
    return maxDelta <= 1 && totalDelta / transitionsA.length <= 0.5;
}

function zNamedDigitalTraces(split) {
    var traces = [];
    if (!split.logicLanes.length) {
        return { mapping: '', traces: traces };
    }

    var lane0Bits = zActiveBits(split.logicLanes[0]);
    if (split.logicLanes.length >= 2 && zLooksLikeMirroredLowByte(split.logicLanes[0], split.logicLanes[1])) {
        lane0Bits.forEach(function(bit) {
            var trace = zBitTrace(split.logicLanes[0], bit);
            traces.push({
                name: 'D' + bit,
                digitalLine: bit,
                volts: trace.volts,
                raw: trace.raw,
                observedLabels: ['L0.B' + bit, 'L1.B' + bit],
            });
        });
        return { mapping: 'mirrored D7-D0 byte lanes', traces: traces };
    }

    lane0Bits.forEach(function(bit) {
        var trace = zBitTrace(split.logicLanes[0], bit);
        traces.push({
            name: 'D' + bit,
            digitalLine: bit,
            volts: trace.volts,
            raw: trace.raw,
            observedLabels: ['L0.B' + bit],
        });
    });

    if (split.logicLanes.length >= 2) {
        zActiveBits(split.logicLanes[1]).forEach(function(bit) {
            var trace = zBitTrace(split.logicLanes[1], bit);
            traces.push({
                name: 'D' + (8 + bit),
                digitalLine: 8 + bit,
                volts: trace.volts,
                raw: trace.raw,
                observedLabels: ['L1.B' + bit],
            });
        });
        return { mapping: 'D7-D0 + D15-D8 byte lanes', traces: traces };
    }

    return { mapping: 'single D7-D0 byte lane', traces: traces };
}

function parseZ(buffer) {
    var w = new Rigol1000zWfm.Rigol1000zWfm(new KaitaiStream(buffer), null, null);
    var h = w.header;
    var all = toU8(w.data.raw);
    var spp = h.secondsPerPoint;
    var tOff = h.timeOffset;
    var stride = h.stride;
    var enabledFlags = [h.ch1Enabled, h.ch2Enabled, h.ch3Enabled, h.ch4Enabled];
    var analogCount = enabledFlags.reduce(function(total, enabled) {
        return total + (enabled ? 1 : 0);
    }, 0);
    var split = zSplitRawPayload(all, analogCount);
    var channels = [];
    for (var ci = 0; ci < 4; ci++) {
        var chh = h.ch[ci];
        if (!enabledFlags[ci]) {
            continue;
        }
        var raw;
        if (split.usesLogicLayout && analogCount === 1 && split.analogLanes.length) {
            raw = split.analogLanes[0];
        } else {
            var offset;
            if (stride === 1) {
                offset = 0;
            } else if (stride === 2) {
                var anyLower = false;
                for (var j = 0; j < ci; j++) {
                    if (enabledFlags[j]) {
                        anyLower = true;
                        break;
                    }
                }
                offset = anyLower ? 0 : 1;
            } else {
                offset = 3 - ci;
            }
            raw = new Uint8Array(h.points);
            for (var src = offset, copyIndex = 0; copyIndex < raw.length; copyIndex++, src += stride) {
                raw[copyIndex] = all[src];
            }
        }
        var points = raw.length;
        var start = tOff - points * spp / 2;
        var times = new Float64Array(points);
        var volts = new Float64Array(points);
        for (var i = 0; i < points; i++) {
            times[i] = start + i * spp;
            volts[i] = chh.yScale * (127 - raw[i]) - chh.yOffset;
        }
        channels.push({
            name: 'CH' + (ci + 1),
            color: CH_COLORS[ci],
            kind: 'analog',
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: ci + 1,
            points: points,
            coupling: enumName(Rigol1000zWfm.Rigol1000zWfm.CouplingEnum, chh.coupling).toUpperCase(),
            voltPerDiv: chh.voltPerDivision,
            voltOffset: chh.voltOffset,
            probeValue: chh.probeValue,
            inverted: chh.inverted,
            timeScale: h.timeScale,
            timeOffset: tOff,
            secondsPerPoint: spp,
        });
    }

    if (split.usesLogicLayout) {
        var namedDigital = zNamedDigitalTraces(split);
        namedDigital.traces.forEach(function(trace) {
            var points = trace.volts.length;
            var start = tOff - points * spp / 2;
            var times = new Float64Array(points);
            for (var i = 0; i < points; i++) {
                times[i] = start + i * spp;
            }
            channels.push({
                name: trace.name,
                infoLabel: trace.name,
                kind: 'digital',
                color: CH_COLORS[channels.length % CH_COLORS.length],
                times: times,
                volts: trace.volts,
                raw: trace.raw,
                channelNumber: trace.digitalLine,
                points: points,
                coupling: 'DIGITAL',
                voltPerDiv: 0.25,
                voltOffset: 0,
                probeValue: 1,
                inverted: false,
                timeScale: h.timeScale,
                timeOffset: tOff,
                secondsPerPoint: spp,
                logicMapping: namedDigital.mapping,
                observedLabels: trace.observedLabels.slice(),
            });
        });
    }
    return {
        format: 'DS1000Z',
        fileModel: w.preheader.modelNumber,
        userModel: 'Z',
        parserModel: 'wfm1000z',
        firmware: w.preheader.firmwareVersion || 'unknown',
        triggerInfo: null,
        channels: channels,
    };
}

function effective2000TimeOffset(h) {
    var modelNumber = h.modelNumber || '';
    var firmwareVersion = h.firmwareVersion || '';

    // Older DS2A captures store a nonzero time offset even though the
    // saved screenshot shows the trigger marker centered.
    if (modelNumber.indexOf('DS2A') === 0 && firmwareVersion === '00.03.00.01.03') {
        return 0;
    }

    return h.timeOffset;
}

function parse2000(buffer) {
    var w = new Rigol2000Wfm.Rigol2000Wfm(new KaitaiStream(buffer), null, null);
    var h = w.header;
    var channels = [];
    var spp = h.secondsPerPoint;
    var adjTOff = effective2000TimeOffset(h) + h.zPtOffset * spp;
    var start = adjTOff - h.storageDepth * spp / 2;
    var rawArrays = [h.raw1, h.raw2, h.raw3, h.raw4];
    for (var ci = 0; ci < 4; ci++) {
        var chh = h.ch[ci];
        if (!chh.enabled) {
            continue;
        }
        var raw = toU8(rawArrays[ci]);
        if (!raw || raw.length === 0) {
            continue;
        }
        var n = raw.length;
        var times = new Float64Array(n);
        var volts = new Float64Array(n);
        for (var i = 0; i < n; i++) {
            times[i] = start + i * spp;
            volts[i] = -chh.voltScale * (127 - raw[i]) - chh.voltOffset;
        }
        channels.push({
            name: 'CH' + (ci + 1),
            color: CH_COLORS[ci],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: ci + 1,
            points: n,
            coupling: enumName(Rigol2000Wfm.Rigol2000Wfm.CouplingEnum, chh.coupling).toUpperCase(),
            voltPerDiv: chh.voltPerDivision,
            voltOffset: chh.voltOffset,
            probeValue: chh.probeValue || 1,
            inverted: chh.inverted || false,
            timeScale: h.timeScale,
            timeOffset: adjTOff,
            secondsPerPoint: spp,
        });
    }
    return {
        format: 'DS2000',
        fileModel: 'DS2000',
        serialNumber: h.serialNumber || h.modelNumber || '',
        userModel: '2',
        parserModel: 'wfm2000',
        firmware: h.firmwareVersion || 'unknown',
        triggerInfo: decode2000Trigger(h),
        channels: channels,
    };
}

function parse4000(buffer) {
    var w = new Rigol4000Wfm.Rigol4000Wfm(new KaitaiStream(buffer), null, null);
    var h = w.header;
    var channels = [];
    var spp = h.secondsPerPoint;
    var start = h.timeOffset - h.memDepth * spp / 2;
    var enFlags = [h.enabled.channel1, h.enabled.channel2, h.enabled.channel3, h.enabled.channel4];
    var rawArrays = [h.raw1, h.raw2, h.raw3, h.raw4];
    for (var ci = 0; ci < 4; ci++) {
        if (!enFlags[ci]) {
            continue;
        }
        var raw = toU8(rawArrays[ci]);
        if (!raw || raw.length === 0) {
            continue;
        }
        var n = raw.length;
        var times = new Float64Array(n);
        var volts = new Float64Array(n);
        for (var i = 0; i < n; i++) {
            times[i] = start + i * spp;
            volts[i] = -h.ch[ci].voltScale * (127 - raw[i]) - h.ch[ci].voltOffset;
        }
        channels.push({
            name: 'CH' + (ci + 1),
            color: CH_COLORS[ci],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: ci + 1,
            points: n,
            coupling: enumName(Rigol4000Wfm.Rigol4000Wfm.CouplingEnum, h.ch[ci].coupling).toUpperCase(),
            voltPerDiv: h.ch[ci].voltPerDivision,
            voltOffset: h.ch[ci].voltOffset,
            probeValue: h.ch[ci].probeValue || 1,
            inverted: h.ch[ci].inverted || false,
            timeScale: h.timeScale,
            timeOffset: h.timeOffset,
            secondsPerPoint: spp,
        });
    }
    return {
        format: 'DS4000',
        fileModel: 'DS4000',
        serialNumber: h.serialNumber || h.modelNumber || '',
        userModel: '4',
        parserModel: 'wfm4000',
        firmware: h.firmwareVersion || 'unknown',
        triggerInfo: decode4000Trigger(h),
        channels: channels,
    };
}

function parse6000(buffer) {
    var w = new Rigol6000Wfm.Rigol6000Wfm(new KaitaiStream(buffer), null, null);
    var h = w.header;
    var channels = [];
    var spp = h.secondsPerPoint;
    var start = h.timeOffset;
    var enFlags = [h.enabled.channel1, h.enabled.channel2, h.enabled.channel3, h.enabled.channel4];
    var rawArrays = [h.raw1, h.raw2, h.raw3, h.raw4];
    for (var ci = 0; ci < 4; ci++) {
        if (!enFlags[ci]) {
            continue;
        }
        var raw = toU8(rawArrays[ci]);
        if (!raw || raw.length === 0) {
            continue;
        }
        var n = raw.length;
        var times = new Float64Array(n);
        var volts = new Float64Array(n);
        for (var i = 0; i < n; i++) {
            times[i] = start + i * spp;
            volts[i] = -h.ch[ci].voltScale * (127 - raw[i]) - h.ch[ci].voltOffset;
        }
        channels.push({
            name: 'CH' + (ci + 1),
            color: CH_COLORS[ci],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: ci + 1,
            points: n,
            coupling: enumName(Rigol6000Wfm.Rigol6000Wfm.CouplingEnum, h.ch[ci].coupling).toUpperCase(),
            voltPerDiv: h.ch[ci].voltPerDivision,
            voltOffset: h.ch[ci].voltOffset,
            probeValue: h.ch[ci].probeValue || 1,
            inverted: h.ch[ci].inverted || false,
            timeScale: h.timeScale,
            timeOffset: h.timeOffset,
            secondsPerPoint: spp,
        });
    }
    return {
        format: 'DS6000',
        fileModel: h.modelNumber || 'DS6000',
        serialNumber: h.modelNumber || '',
        userModel: '6',
        parserModel: 'wfm6000',
        firmware: h.firmwareVersion || 'unknown',
        triggerInfo: null,
        channels: channels,
    };
}

function parseBinWaveforms(w, format, userModel, parserModel) {
    var channels = [];
    var fileModel = format;
    var firmware = w.fileHeader && w.fileHeader.version ? w.fileHeader.version : 'unknown';
    var analogSlot = 1;
    var logicLane = 0;
    for (var wi = 0; wi < w.waveforms.length; wi++) {
        var wfm = w.waveforms[wi];
        var wh = wfm.wfmHeader;
        var dh = wfm.dataHeader;
        var n = wh.nPts;
        fileModel = modelFromFrameString(wh.frameString, fileModel);
        var timeScale = wh.xDisplayRange > 0 ? wh.xDisplayRange / 10 : n * wh.xIncrement / 10;
        var timeOffset = n * wh.xIncrement / 2 - wh.xOrigin;

        var isLogicWaveform = (
            wh.waveformType === 6 ||
            dh.bufferType === 6 ||
            /^LA/i.test(wh.waveformLabel || '')
        );

        if (isLogicWaveform) {
            var logicSamples = null;
            if (dh.bufferType === 6 && dh.bytesPerPoint === 1) {
                logicSamples = wfm.dataRaw.slice(0);
            }
            else if (dh.bufferType === 5 && dh.bytesPerPoint === 4) {
                var sampleCount = Math.floor(wfm.dataRaw.length / 4);
                logicSamples = new Uint8Array(sampleCount);
                var logicView = new DataView(wfm.dataRaw.buffer, wfm.dataRaw.byteOffset, wfm.dataRaw.byteLength);
                for (var sampleIndex = 0; sampleIndex < sampleCount; sampleIndex++) {
                    var sample = logicView.getFloat32(sampleIndex * 4, true);
                    if (!Number.isFinite(sample)) {
                        sample = 0;
                    }
                    if (sample < 0) {
                        sample = 0;
                    }
                    else if (sample > 255) {
                        sample = 255;
                    }
                    logicSamples[sampleIndex] = Math.trunc(sample);
                }
            }

            if (!logicSamples || logicSamples.length !== n) {
                throw new Error('RG01 logic waveform payload length does not match the header point count.');
            }

            var bitBase = logicLane * 8;
            var laneMapping = logicLane === 0 ? 'LA D7-D0' : ('LA D' + (bitBase + 7) + '-D' + bitBase);
            var logicTimes = new Float64Array(n);
            for (var logicTimeIndex = 0; logicTimeIndex < n; logicTimeIndex++) {
                logicTimes[logicTimeIndex] = -wh.xOrigin + logicTimeIndex * wh.xIncrement;
            }
            logicLane += 1;
            for (var bit = 0; bit < 8; bit++) {
                var trace = zBitTrace(logicSamples, bit);
                channels.push({
                    name: 'D' + (bitBase + bit),
                    infoLabel: 'D' + (bitBase + bit),
                    kind: 'digital',
                    color: CH_COLORS[channels.length % CH_COLORS.length],
                    times: logicTimes,
                    volts: trace.volts,
                    raw: trace.raw,
                    channelNumber: bitBase + bit,
                    points: n,
                    coupling: 'DIGITAL',
                    voltPerDiv: 0.25,
                    voltOffset: 0,
                    probeValue: 1,
                    inverted: false,
                    timeScale: timeScale,
                    timeOffset: timeOffset,
                    secondsPerPoint: wh.xIncrement,
                    logicMapping: laneMapping,
                });
            }
            continue;
        }

        if (dh.bytesPerPoint !== 4 || dh.bufferType < 1 || dh.bufferType > 5) {
            continue;
        }
        var dataRaw = wfm.dataRaw;
        var dv = new DataView(dataRaw.buffer, dataRaw.byteOffset, dataRaw.byteLength);
        var times = new Float64Array(n);
        var volts = new Float64Array(n);
        var vMin = Infinity;
        var vMax = -Infinity;
        for (var i = 0; i < n; i++) {
            times[i] = -wh.xOrigin + i * wh.xIncrement;
            var v = dv.getFloat32(i * 4, true);
            volts[i] = v;
            if (v < vMin) {
                vMin = v;
            }
            if (v > vMax) {
                vMax = v;
            }
        }
        channels.push({
            name: wh.waveformLabel || ('CH' + analogSlot),
            color: CH_COLORS[channels.length % CH_COLORS.length],
            times: times,
            volts: volts,
            raw: proxyRawFromCalibrated(volts),
            channelNumber: channelNumberFromName(wh.waveformLabel, analogSlot),
            points: n,
            coupling: 'unknown',
            voltPerDiv: vMax > vMin ? (vMax - vMin) / 8 : 1,
            voltOffset: 0,
            probeValue: 1,
            inverted: false,
            timeScale: timeScale,
            timeOffset: timeOffset,
            secondsPerPoint: wh.xIncrement,
        });
        analogSlot += 1;
    }
    return {
        format: format,
        fileModel: fileModel,
        userModel: userModel,
        parserModel: parserModel,
        firmware: firmware,
        triggerInfo: null,
        channels: channels,
    };
}

function parseBin5000(buffer) {
    return parseBinWaveforms(
        new RigolMso5000Bin.RigolMso5000Bin(new KaitaiStream(buffer), null, null),
        'MSO5000',
        '5',
        'bin5000'
    );
}

function parseBin70008000(buffer) {
    return parseBinWaveforms(
        new Rigol70008000Bin.Rigol70008000Bin(new KaitaiStream(buffer), null, null),
        'MSO7000/8000',
        '7',
        'bin7000_8000'
    );
}

function buildSiglentFixedHeaderResult(options) {
    var payload = options.payload;
    var enabled = options.enabled;
    var waveLength = options.waveLength;
    var sampleRate = options.sampleRate;
    var sampleWidth = options.sampleWidth || 1;
    var littleEndian = options.littleEndian !== false;
    var analogCount = 0;
    var channels = [];
    var mathTraces = options.mathTraces || [];
    var mathBytes = 0;
    // The verified V4.0 conversion subtracts vert_offset and applies the probe
    // factor; the earlier revisions follow the vendor document as written.
    var isV4 = options.revision === 'V4.0';
    var sampleBytes = waveLength * sampleWidth;
    var centerCode = Math.pow(2, 8 * sampleWidth - 1);
    var xIncrement = 1 / sampleRate;
    var timeScale = waveLength > 0 ? waveLength * xIncrement / 10 : 1e-3;

    if (!(sampleRate > 0)) {
        throw new Error('Siglent ' + options.revision + ' file reports a non-positive sample rate.');
    }
    if (!(waveLength > 0)) {
        throw new Error('Siglent ' + options.revision + ' file reports a non-positive waveform length.');
    }

    for (var countIndex = 0; countIndex < Math.min(4, enabled.length); countIndex++) {
        if (enabled[countIndex]) {
            analogCount += 1;
        }
    }
    if (!analogCount && !mathTraces.length) {
        throw new Error('Siglent ' + options.revision + ' file does not enable any of the first four analog channels.');
    }
    for (var mathIndex = 0; mathIndex < mathTraces.length; mathIndex++) {
        mathBytes += mathTraces[mathIndex].points * sampleWidth;
    }
    if (payload.length < analogCount * sampleBytes + mathBytes) {
        throw new Error(
            'Siglent ' + options.revision + ' payload is too short for ' +
            analogCount + ' enabled analog channel(s) and ' + mathTraces.length + ' math trace(s).'
        );
    }

    var offset = 0;
    for (var slot = 0; slot < Math.min(4, enabled.length); slot++) {
        if (!enabled[slot]) {
            continue;
        }

        var chunk = payload.subarray(offset, offset + sampleBytes);
        var view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        var times = new Float64Array(waveLength);
        var volts = new Float64Array(waveLength);
        var raw = new Uint8Array(waveLength);
        var vMin = Infinity;
        var vMax = -Infinity;
        var codePerDiv = options.codePerDivs[slot];
        var scale = options.voltDivs[slot] / codePerDiv;
        var voltOffset = options.vertOffsets[slot];
        var probe = isV4 ? (options.probes[slot] || 1) : 1;

        if (!(codePerDiv > 0)) {
            throw new Error('Siglent ' + options.revision + ' channel ' + (slot + 1) + ' has a non-positive code-per-division value.');
        }

        for (var i = 0; i < waveLength; i++) {
            var code = siglentDecodeUnsignedCode(view, i, sampleWidth, littleEndian);
            var voltage = isV4
                ? ((code - centerCode) * scale - voltOffset) * probe
                : (code - centerCode) * scale + voltOffset;
            var time = options.xOrigin + i * xIncrement;
            volts[i] = voltage;
            times[i] = time;
            raw[i] = siglentRawByteFromCode(code, sampleWidth);
            if (voltage < vMin) {
                vMin = voltage;
            }
            if (voltage > vMax) {
                vMax = voltage;
            }
        }

        channels.push({
            name: 'CH' + (slot + 1),
            color: CH_COLORS[slot % CH_COLORS.length],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: slot + 1,
            points: waveLength,
            coupling: 'DC',
            voltPerDiv: siglentEstimateVoltPerDiv(vMin, vMax, options.voltDivs[slot] * probe),
            voltOffset: voltOffset,
            unit: (options.units && options.units[slot]) || 'V',
            probeValue: options.probes[slot] || 1,
            inverted: false,
            timeScale: timeScale,
            timeOffset: options.xOrigin,
            secondsPerPoint: xIncrement,
        });

        offset += sampleBytes;
    }

    for (var ti = 0; ti < mathTraces.length; ti++) {
        var trace = mathTraces[ti];
        var mathBytesForTrace = trace.points * sampleWidth;
        var mathChunk = payload.subarray(offset, offset + mathBytesForTrace);
        var mathView = new DataView(mathChunk.buffer, mathChunk.byteOffset, mathChunk.byteLength);
        var mathTimes = new Float64Array(trace.points);
        var mathVolts = new Float64Array(trace.points);
        var mathRaw = new Uint8Array(trace.points);

        offset += mathBytesForTrace;
        if (!(trace.codePerDiv > 0)) {
            throw new Error('Siglent ' + options.revision + ' math trace ' + trace.name + ' has a non-positive code-per-division value.');
        }

        // Same conversion as a V4.0 analog channel, but with the math header
        // fields and no probe factor.
        var mathScale = trace.voltDiv / trace.codePerDiv;
        for (var mj = 0; mj < trace.points; mj++) {
            var mathCode = siglentDecodeUnsignedCode(mathView, mj, sampleWidth, littleEndian);
            mathVolts[mj] = (mathCode - centerCode) * mathScale - trace.vertPos;
            mathTimes[mj] = options.xOrigin + mj * trace.xIncrement;
            mathRaw[mj] = siglentRawByteFromCode(mathCode, sampleWidth);
        }

        channels.push({
            name: trace.name,
            color: CH_COLORS[channels.length % CH_COLORS.length],
            times: mathTimes,
            volts: mathVolts,
            raw: mathRaw,
            channelNumber: channels.length + 1,
            points: trace.points,
            coupling: 'DC',
            voltPerDiv: siglentEstimateVoltPerDiv(0, 0, trace.voltDiv),
            voltOffset: trace.vertPos,
            unit: trace.unit || 'V',
            probeValue: 1,
            inverted: false,
            timeScale: trace.points * trace.xIncrement / 10,
            timeOffset: options.xOrigin,
            secondsPerPoint: trace.xIncrement,
        });
    }

    return {
        format: 'Siglent BIN',
        fileModel: options.model,
        serialNumber: options.serialNumber || '',
        userModel: 'Siglent',
        parserModel: 'siglent_bin',
        firmware: options.firmware || options.revision || 'unknown',
        triggerInfo: null,
        channels: channels,
    };
}

function siglentV4MathTraces(v4) {
    var traces = [];
    for (var index = 0; index < v4.mathSwitch.entries.length; index++) {
        var points = v4.mathStoreLen.entries[index];
        if (!v4.mathSwitch.entries[index] || !(points > 0)) {
            continue;
        }
        traces.push({
            name: 'F' + (index + 1),
            points: points,
            voltDiv: siglentScaledToSi(v4.mathVoltDiv.entries[index]),
            vertPos: siglentScaledToSi(v4.mathVertPos.entries[index]),
            unit: siglentUnitFromWords(v4.mathVoltDiv.entries[index].unitWords),
            codePerDiv: v4.mathVertCodePerDiv,
            xIncrement: v4.mathFTime.entries[index],
        });
    }
    return traces;
}

function siglentV6Slot(header) {
    var index = header.channelIndex;
    if (index >= 1 && index <= 4) {
        return index - 1;
    }
    if (index >= 0 && index < 4) {
        return index;
    }
    var label = String(header.label || '').trim().toUpperCase();
    if (/^CH\s*[1-4]$/.test(label)) {
        return parseInt(label.replace(/\D+/g, ''), 10) - 1;
    }
    return -1;
}

function parseSiglentBin(buffer, revision) {
    if (revision === 'old') {
        throw new Error(
            'Siglent old-platform files are detected, but wfmview does not normalize them yet ' +
            'because the vendor documentation leaves their family-specific scaling ambiguous.'
        );
    }

    if (revision === 'v0_1') {
        var v01 = new SiglentV01Bin.SiglentV01Bin(new KaitaiStream(buffer), null, null);
        return buildSiglentFixedHeaderResult({
            revision: 'V0.1',
            model: 'Siglent V0.1',
            payload: v01.waveData,
            enabled: [Boolean(v01.ch1On), Boolean(v01.ch2On), Boolean(v01.ch3On), Boolean(v01.ch4On)],
            voltDivs: [
                siglentScaledToSi(v01.ch1VoltDiv),
                siglentScaledToSi(v01.ch2VoltDiv),
                siglentScaledToSi(v01.ch3VoltDiv),
                siglentScaledToSi(v01.ch4VoltDiv),
            ],
            vertOffsets: [
                siglentScaledToSi(v01.ch1VertOffset),
                siglentScaledToSi(v01.ch2VertOffset),
                siglentScaledToSi(v01.ch3VertOffset),
                siglentScaledToSi(v01.ch4VertOffset),
            ],
            probes: [1, 1, 1, 1],
            waveLength: v01.waveLength,
            sampleRate: siglentScaledToSi(v01.sampleRate),
            xOrigin: -(siglentScaledToSi(v01.timeDiv) * 14 / 2),
            codePerDivs: [25, 25, 25, 25],
        });
    }

    if (revision === 'v0_2') {
        var v02 = new SiglentV02Bin.SiglentV02Bin(new KaitaiStream(buffer), null, null);
        return buildSiglentFixedHeaderResult({
            revision: 'V0.2',
            model: 'Siglent V0.2',
            payload: v02.waveData,
            enabled: [Boolean(v02.ch1On), Boolean(v02.ch2On), Boolean(v02.ch3On), Boolean(v02.ch4On)],
            voltDivs: [
                siglentScaledToSi(v02.ch1VoltDiv),
                siglentScaledToSi(v02.ch2VoltDiv),
                siglentScaledToSi(v02.ch3VoltDiv),
                siglentScaledToSi(v02.ch4VoltDiv),
            ],
            vertOffsets: [
                siglentScaledToSi(v02.ch1VertOffset),
                siglentScaledToSi(v02.ch2VertOffset),
                siglentScaledToSi(v02.ch3VertOffset),
                siglentScaledToSi(v02.ch4VertOffset),
            ],
            probes: [1, 1, 1, 1],
            waveLength: v02.waveLength,
            sampleRate: siglentScaledToSi(v02.sampleRate),
            xOrigin: -(siglentScaledToSi(v02.timeDiv) * 14 / 2),
            codePerDivs: [25, 25, 25, 25],
        });
    }

    if (revision === 'v1') {
        var v1 = new SiglentV1Bin.SiglentV1Bin(new KaitaiStream(buffer), null, null);
        return buildSiglentFixedHeaderResult({
            revision: 'V1.0',
            model: 'Siglent V1.0',
            payload: v1.waveData,
            enabled: v1.chOn.entries.map(Boolean),
            voltDivs: v1.chVoltDiv.entries.map(siglentScaledToSi),
            vertOffsets: v1.chVertOffset.entries.map(siglentScaledToSi),
            probes: [1, 1, 1, 1],
            waveLength: v1.waveLength,
            sampleRate: siglentScaledToSi(v1.sampleRate),
            xOrigin: -(siglentScaledToSi(v1.timeDiv) * 14 / 2),
            codePerDivs: [25, 25, 25, 25],
        });
    }

    if (revision === 'v2') {
        var v2 = new SiglentV2Bin.SiglentV2Bin(new KaitaiStream(buffer), null, null);
        return buildSiglentFixedHeaderResult({
            revision: 'V2.0',
            model: 'Siglent V2.0',
            payload: v2.waveData,
            enabled: v2.chOn.entries.map(Boolean),
            voltDivs: v2.chVoltDiv.entries.map(siglentScaledToSi),
            vertOffsets: v2.chVertOffset.entries.map(siglentScaledToSi),
            probes: v2.chProbe.entries.slice(),
            waveLength: v2.waveLength,
            sampleRate: siglentScaledToSi(v2.sampleRate),
            xOrigin: -(siglentScaledToSi(v2.timeDiv) * 14 / 2),
            codePerDivs: [25, 25, 25, 25],
            sampleWidth: v2.dataWidth === 0 ? 1 : 2,
        });
    }

    if (revision === 'v3') {
        var v3 = new SiglentV3Bin.SiglentV3Bin(new KaitaiStream(buffer), null, null);
        return buildSiglentFixedHeaderResult({
            revision: 'V3.0',
            model: 'Siglent V3.0',
            payload: v3.waveData,
            enabled: v3.chOn.entries.map(Boolean),
            voltDivs: v3.chVoltDiv.entries.map(siglentScaledToSi),
            vertOffsets: v3.chVertOffset.entries.map(siglentScaledToSi),
            probes: v3.chProbe.entries.slice(),
            waveLength: v3.waveLength,
            sampleRate: siglentScaledToSi(v3.sampleRate),
            xOrigin: -(siglentScaledToSi(v3.timeDiv) * v3.horiDivNum / 2) - siglentScaledToSi(v3.timeDelay),
            codePerDivs: v3.chVertCodePerDiv.entries.slice(),
            sampleWidth: v3.dataWidth === 0 ? 1 : 2,
            littleEndian: v3.byteOrder === 0,
        });
    }

    if (revision === 'v4') {
        var v4 = new SiglentV4Bin.SiglentV4Bin(new KaitaiStream(buffer), null, null);
        var v4Grid = v4.horiDivNum;
        var v4Origin;
        if (v4.zoomSwitch) {
            // A zoom (Z1-Z4) save stores a slice of the parent record, so its time
            // axis comes from the zoom window.  Its centre sits at
            // +zoom_trig_delay_val -- the opposite sign to the main axis's time_delay.
            var zoomTimeDiv = siglentScaledToSi(v4.zoomTdVal);
            v4Origin = siglentScaledToSi(v4.zoomTrigDelayVal) - zoomTimeDiv * v4Grid / 2;
        } else {
            v4Origin = -(siglentScaledToSi(v4.timeDiv) * v4Grid / 2) - siglentScaledToSi(v4.timeDelay);
        }
        return buildSiglentFixedHeaderResult({
            revision: 'V4.0',
            model: 'Siglent V4.0',
            payload: v4.waveData,
            enabled: v4.chOn14.entries.map(Boolean),
            voltDivs: v4.chVoltDiv14.entries.map(siglentScaledToSi),
            vertOffsets: v4.chVertOffset14.entries.map(siglentScaledToSi),
            probes: v4.chProbe14.entries.slice(),
            waveLength: v4.waveLength,
            sampleRate: siglentScaledToSi(v4.sampleRate),
            xOrigin: v4Origin,
            codePerDivs: v4.chVertCodePerDiv14.entries.slice(),
            sampleWidth: v4.dataWidth === 0 ? 1 : 2,
            littleEndian: v4.byteOrder === 0,
            units: v4.chVoltDiv14.entries.map(function(node) {
                return siglentUnitFromWords(node.unitWords);
            }),
            mathTraces: siglentV4MathTraces(v4),
        });
    }

    if (revision === 'v5') {
        var v5 = new SiglentV5Bin.SiglentV5Bin(new KaitaiStream(buffer), null, null);
        return buildSiglentFixedHeaderResult({
            revision: 'V5.0',
            model: 'Siglent V5.0',
            payload: v5.waveData,
            enabled: [Boolean(v5.ch1On), Boolean(v5.ch2On), Boolean(v5.ch3On), Boolean(v5.ch4On)],
            voltDivs: [
                siglentScaledToSi(v5.ch1VoltDiv),
                siglentScaledToSi(v5.ch2VoltDiv),
                siglentScaledToSi(v5.ch3VoltDiv),
                siglentScaledToSi(v5.ch4VoltDiv),
            ],
            vertOffsets: [
                siglentScaledToSi(v5.ch1VertOffset),
                siglentScaledToSi(v5.ch2VertOffset),
                siglentScaledToSi(v5.ch3VertOffset),
                siglentScaledToSi(v5.ch4VertOffset),
            ],
            probes: [1, 1, 1, 1],
            waveLength: v5.waveLength,
            sampleRate: siglentScaledToSi(v5.sampleRate),
            xOrigin: -(siglentScaledToSi(v5.timeDiv) * 14 / 2),
            codePerDivs: [25, 25, 25, 25],
        });
    }

    if (revision === 'v6') {
        var v6 = new SiglentV6Bin.SiglentV6Bin(new KaitaiStream(buffer), null, null);
        var channels = [];
        var seen = {};

        for (var wi = 0; wi < v6.waveforms.length; wi++) {
            var waveform = v6.waveforms[wi];
            var wh = waveform.header;
            var slot = siglentV6Slot(wh);
            if (slot < 0 || wh.dataNumber <= 0) {
                continue;
            }
            if (wh.dataBytes % wh.dataNumber !== 0) {
                throw new Error('Siglent V6.0 waveform byte count does not divide evenly by its point count.');
            }

            var sampleWidth = wh.dataBytes / wh.dataNumber;
            if (sampleWidth !== 1 && sampleWidth !== 2 && sampleWidth !== 4) {
                throw new Error('Unsupported Siglent V6.0 sample width (' + sampleWidth + ' bytes per point).');
            }

            var times = new Float64Array(wh.dataNumber);
            var volts = new Float64Array(wh.dataNumber);
            var raw = new Uint8Array(wh.dataNumber);
            var view = new DataView(waveform.dataRaw.buffer, waveform.dataRaw.byteOffset, waveform.dataRaw.byteLength);
            var xOrigin = -wh.horiOriginPos * wh.horiInterval;
            var vMin = Infinity;
            var vMax = -Infinity;

            for (var i = 0; i < wh.dataNumber; i++) {
                var code = siglentDecodeUnsignedCode(view, i, sampleWidth, true);
                var voltage = (code - wh.vertOriginPos) * wh.vertInterval;
                volts[i] = voltage;
                times[i] = xOrigin + i * wh.horiInterval;
                raw[i] = siglentRawByteFromCode(code, sampleWidth);
                if (voltage < vMin) {
                    vMin = voltage;
                }
                if (voltage > vMax) {
                    vMax = voltage;
                }
            }

            var channelNumber = slot + 1;
            var baseName = normalizedChannelName(wh.label, channelNumber);
            seen[channelNumber] = (seen[channelNumber] || 0) + 1;
            var name = seen[channelNumber] > 1 ? (baseName + ' #' + seen[channelNumber]) : baseName;

            channels.push({
                name: name,
                color: CH_COLORS[slot % CH_COLORS.length],
                times: times,
                volts: volts,
                raw: raw,
                channelNumber: channelNumber,
                points: wh.dataNumber,
                coupling: 'DC',
                voltPerDiv: siglentEstimateVoltPerDiv(vMin, vMax, Math.abs(wh.vertScale)),
                voltOffset: 0,
                probeValue: 1,
                inverted: false,
                timeScale: wh.dataNumber > 0 ? wh.dataNumber * wh.horiInterval / 10 : 1e-3,
                timeOffset: xOrigin,
                secondsPerPoint: wh.horiInterval,
            });
        }

        if (!channels.length) {
            throw new Error('No supported analog waveform records were found in this Siglent V6.0 capture.');
        }

        channels.sort(function(a, b) {
            if (a.channelNumber !== b.channelNumber) {
                return a.channelNumber - b.channelNumber;
            }
            return a.name.localeCompare(b.name);
        });

        return {
            format: 'Siglent BIN',
            fileModel: v6.fileHeader.module || 'Siglent',
            serialNumber: v6.fileHeader.serial || '',
            userModel: 'Siglent',
            parserModel: 'siglent_bin',
            firmware: v6.fileHeader.softwareVersion || 'V6.0',
            triggerInfo: null,
            channels: channels,
        };
    }

    throw new Error('Unsupported Siglent revision: ' + revision);
}

function rohdeSchwarzParseMetadata(buffer) {
    if (typeof DOMParser === 'undefined') {
        throw new Error('This browser cannot parse Rohde & Schwarz XML metadata.');
    }

    var xmlText = decodeUtf8Bytes(new Uint8Array(buffer));
    var doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) {
        throw new Error('Could not parse Rohde & Schwarz XML metadata.');
    }

    var tags = {};
    var nodes = doc.getElementsByTagName('*');
    for (var i = 0; i < nodes.length; i++) {
        var name = nodes[i].getAttribute('Name');
        if (name && !Object.prototype.hasOwnProperty.call(tags, name)) {
            tags[name] = nodes[i];
        }
    }

    return {
        root: doc.documentElement,
        tags: tags,
    };
}

function rohdeSchwarzRequireTag(tags, key) {
    if (!Object.prototype.hasOwnProperty.call(tags, key)) {
        throw new Error("Rohde & Schwarz metadata is missing required tag '" + key + "'.");
    }
    return tags[key];
}

function rohdeSchwarzTagValue(tags, key) {
    var tag = rohdeSchwarzRequireTag(tags, key);
    var value = tag.getAttribute('Value');
    if (value === null) {
        throw new Error("Rohde & Schwarz tag '" + key + "' is missing a Value attribute.");
    }
    return value;
}

function rohdeSchwarzTagFloat(tags, key) {
    var value = parseFloat(rohdeSchwarzTagValue(tags, key));
    if (!Number.isFinite(value)) {
        throw new Error("Rohde & Schwarz tag '" + key + "' is not numeric.");
    }
    return value;
}

function rohdeSchwarzTagInt(tags, key) {
    var value = parseInt(rohdeSchwarzTagValue(tags, key), 10);
    if (!Number.isFinite(value)) {
        throw new Error("Rohde & Schwarz tag '" + key + "' is not an integer.");
    }
    return value;
}

function rohdeSchwarzStripPrefix(value, prefix) {
    var text = String(value || '');
    return text.indexOf(prefix) === 0 ? text.substring(prefix.length) : text;
}

function rohdeSchwarzChannelSlotFromSource(sourceName) {
    var cleaned = rohdeSchwarzStripPrefix(sourceName, 'eRS_SIGNAL_SOURCE_').toUpperCase();
    var match = /(?:CH|C)(\d)/.exec(cleaned);
    if (!match) {
        return -1;
    }
    var slot = parseInt(match[1], 10) - 1;
    return slot >= 0 && slot < 4 ? slot : -1;
}

function rohdeSchwarzDisplayName(sourceName, fallbackSlot) {
    var slot = rohdeSchwarzChannelSlotFromSource(sourceName);
    if (slot >= 0) {
        return 'CH' + (slot + 1);
    }
    var cleaned = rohdeSchwarzStripPrefix(sourceName, 'eRS_SIGNAL_SOURCE_').toUpperCase();
    return cleaned || ('CH' + (fallbackSlot + 1));
}

function rohdeSchwarzActiveSources(tags) {
    var multiExport = rohdeSchwarzStripPrefix(rohdeSchwarzTagValue(tags, 'MultiChannelExport'), 'eRS_ONOFF_');
    var active = [];
    var state;
    var source;
    var key;
    var sourceName;
    var slot;

    if (multiExport === 'ON') {
        state = rohdeSchwarzRequireTag(tags, 'MultiChannelExportState');
        source = rohdeSchwarzRequireTag(tags, 'MultiChannelSource');
        for (var i = 0; i < 4; i++) {
            key = 'I_' + i;
            if (state.getAttribute(key) !== 'eRS_ONOFF_ON') {
                continue;
            }
            sourceName = source.getAttribute(key) || 'eRS_SIGNAL_SOURCE_NONE';
            slot = rohdeSchwarzChannelSlotFromSource(sourceName);
            if (slot < 0) {
                continue;
            }
            active.push({
                sourceName: sourceName,
                slot: slot,
                xmlIndex: key,
            });
        }
        return active;
    }

    sourceName = rohdeSchwarzTagValue(tags, 'Source');
    slot = rohdeSchwarzChannelSlotFromSource(sourceName);
    if (slot < 0) {
        slot = 0;
    }
    active.push({
        sourceName: sourceName,
        slot: slot,
        xmlIndex: null,
    });
    return active;
}

function rohdeSchwarzChannelVerticalScale(tags, xmlIndex) {
    if (xmlIndex === null) {
        return rohdeSchwarzTagFloat(tags, 'VerticalScale');
    }
    var tag = rohdeSchwarzRequireTag(tags, 'MultiChannelVerticalScale');
    var value = parseFloat(tag.getAttribute(xmlIndex));
    if (!Number.isFinite(value)) {
        throw new Error('Rohde & Schwarz metadata is missing channel scale for ' + xmlIndex + '.');
    }
    return value;
}

function rohdeSchwarzChannelVerticalOffset(tags, xmlIndex) {
    if (xmlIndex === null) {
        return rohdeSchwarzTagFloat(tags, 'VerticalOffset');
    }
    var tag = rohdeSchwarzRequireTag(tags, 'MultiChannelVerticalOffset');
    var value = parseFloat(tag.getAttribute(xmlIndex));
    if (!Number.isFinite(value)) {
        throw new Error('Rohde & Schwarz metadata is missing channel offset for ' + xmlIndex + '.');
    }
    return value;
}

function rohdeSchwarzRawScaling(tags, xmlIndex) {
    var quantisationLevels = rohdeSchwarzTagInt(tags, 'NofQuantisationLevels');
    if (quantisationLevels <= 0) {
        throw new Error('Rohde & Schwarz metadata reports a non-positive quantisation level count.');
    }

    var positionDiv;
    var verticalScale;
    var offset;
    var stepFactor;

    if (xmlIndex === null) {
        positionDiv = rohdeSchwarzTagFloat(tags, 'VerticalPosition');
        verticalScale = rohdeSchwarzTagFloat(tags, 'VerticalScale');
        offset = rohdeSchwarzTagFloat(tags, 'VerticalOffset');
        stepFactor = parseFloat(rohdeSchwarzRequireTag(tags, 'VerticalScale').getAttribute('StepFactor'));
    } else {
        var positionTag = rohdeSchwarzRequireTag(tags, 'MultiChannelVerticalPosition');
        var scaleTag = rohdeSchwarzRequireTag(tags, 'MultiChannelVerticalScale');
        var offsetTag = rohdeSchwarzRequireTag(tags, 'MultiChannelVerticalOffset');
        positionDiv = parseFloat(positionTag.getAttribute(xmlIndex));
        verticalScale = parseFloat(scaleTag.getAttribute(xmlIndex));
        offset = parseFloat(offsetTag.getAttribute(xmlIndex));
        stepFactor = parseFloat(scaleTag.getAttribute('StepFactor'));
    }

    if (!Number.isFinite(positionDiv) || !Number.isFinite(verticalScale) || !Number.isFinite(offset) || !Number.isFinite(stepFactor)) {
        throw new Error('Rohde & Schwarz scaling metadata is incomplete.');
    }

    var position = positionDiv * verticalScale;
    return {
        factor: (stepFactor * verticalScale) / quantisationLevels,
        offset: offset - position,
    };
}

function rohdeSchwarzExpectedFormatCode(signalFormat) {
    if (signalFormat === 'eRS_SIGNAL_FORMAT_INT8BIT') {
        return 0;
    }
    if (signalFormat === 'eRS_SIGNAL_FORMAT_INT16BIT') {
        return 1;
    }
    if (signalFormat === 'eRS_SIGNAL_FORMAT_FLOAT') {
        return 4;
    }
    if (signalFormat === 'eRS_SIGNAL_FORMAT_XYDOUBLEFLOAT') {
        return 6;
    }
    throw new Error('Unsupported Rohde & Schwarz SignalFormat: ' + signalFormat);
}

function rohdeSchwarzDecodeSingleAcquisition(payloadBytes, signalFormat, channelCount, hardwareRecordLength, leadingSamples, recordLength, activeSources, tags) {
    if (recordLength <= 0) {
        throw new Error('Rohde & Schwarz metadata reports a non-positive RecordLength.');
    }
    if (hardwareRecordLength <= 0) {
        throw new Error('Rohde & Schwarz metadata reports a non-positive SignalHardwareRecordLength.');
    }
    if (leadingSamples < 0 || leadingSamples + recordLength > hardwareRecordLength) {
        throw new Error('Rohde & Schwarz metadata reports an invalid LeadingSettlingSamples / RecordLength combination.');
    }

    var expectedRows = hardwareRecordLength;
    var payload = toU8(payloadBytes);
    var xOrigin;
    var xStop;
    var xIncrement;
    var channelData;
    var dv;
    var i;
    var ci;
    var row;

    if (signalFormat === 'eRS_SIGNAL_FORMAT_FLOAT') {
        if (payload.byteLength !== expectedRows * channelCount * 4) {
            throw new Error(
                'Rohde & Schwarz float payload length does not match its XML metadata.'
            );
        }
        dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        xOrigin = rohdeSchwarzTagFloat(tags, 'XStart');
        xStop = rohdeSchwarzTagFloat(tags, 'XStop');
        xIncrement = (xStop - xOrigin) / recordLength;
        channelData = [];
        for (ci = 0; ci < channelCount; ci++) {
            channelData.push(new Float64Array(recordLength));
        }
        for (i = 0; i < recordLength; i++) {
            row = leadingSamples + i;
            for (ci = 0; ci < channelCount; ci++) {
                channelData[ci][i] = dv.getFloat32((row * channelCount + ci) * 4, true);
            }
        }
        return { xOrigin: xOrigin, xIncrement: xIncrement, channelData: channelData, times: null };
    }

    if (signalFormat === 'eRS_SIGNAL_FORMAT_INT8BIT') {
        if (payload.byteLength !== expectedRows * channelCount) {
            throw new Error(
                'Rohde & Schwarz int8 payload length does not match its XML metadata.'
            );
        }
        dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        xOrigin = rohdeSchwarzTagFloat(tags, 'XStart');
        xStop = rohdeSchwarzTagFloat(tags, 'XStop');
        xIncrement = (xStop - xOrigin) / recordLength;
        channelData = [];
        for (ci = 0; ci < channelCount; ci++) {
            channelData.push(new Float64Array(recordLength));
        }
        for (ci = 0; ci < channelCount; ci++) {
            var int8Scaling = rohdeSchwarzRawScaling(tags, activeSources[ci].xmlIndex);
            for (i = 0; i < recordLength; i++) {
                row = leadingSamples + i;
                channelData[ci][i] = dv.getInt8(row * channelCount + ci) * int8Scaling.factor + int8Scaling.offset;
            }
        }
        return { xOrigin: xOrigin, xIncrement: xIncrement, channelData: channelData, times: null };
    }

    if (signalFormat === 'eRS_SIGNAL_FORMAT_INT16BIT') {
        if (payload.byteLength !== expectedRows * channelCount * 2) {
            throw new Error(
                'Rohde & Schwarz int16 payload length does not match its XML metadata.'
            );
        }
        dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        xOrigin = rohdeSchwarzTagFloat(tags, 'XStart');
        xStop = rohdeSchwarzTagFloat(tags, 'XStop');
        xIncrement = (xStop - xOrigin) / recordLength;
        channelData = [];
        for (ci = 0; ci < channelCount; ci++) {
            channelData.push(new Float64Array(recordLength));
        }
        for (ci = 0; ci < channelCount; ci++) {
            var int16Scaling = rohdeSchwarzRawScaling(tags, activeSources[ci].xmlIndex);
            for (i = 0; i < recordLength; i++) {
                row = leadingSamples + i;
                channelData[ci][i] = dv.getInt16((row * channelCount + ci) * 2, true) * int16Scaling.factor + int16Scaling.offset;
            }
        }
        return { xOrigin: xOrigin, xIncrement: xIncrement, channelData: channelData, times: null };
    }

    if (signalFormat === 'eRS_SIGNAL_FORMAT_XYDOUBLEFLOAT') {
        var rowSize = 8 + channelCount * 4;
        if (payload.byteLength !== expectedRows * rowSize) {
            throw new Error(
                'Rohde & Schwarz XYDOUBLEFLOAT payload length does not match its XML metadata.'
            );
        }
        dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
        var times = new Float64Array(recordLength);
        channelData = [];
        for (ci = 0; ci < channelCount; ci++) {
            channelData.push(new Float64Array(recordLength));
        }
        for (i = 0; i < recordLength; i++) {
            row = leadingSamples + i;
            var rowOffset = row * rowSize;
            times[i] = dv.getFloat64(rowOffset, true);
            for (ci = 0; ci < channelCount; ci++) {
                channelData[ci][i] = dv.getFloat32(rowOffset + 8 + ci * 4, true);
            }
        }
        xOrigin = times[0];
        xIncrement = times.length > 1 ? times[1] - times[0] : (rohdeSchwarzTagFloat(tags, 'XStop') - rohdeSchwarzTagFloat(tags, 'XStart')) / recordLength;
        return { xOrigin: xOrigin, xIncrement: xIncrement, channelData: channelData, times: times };
    }

    throw new Error('Unsupported Rohde & Schwarz SignalFormat: ' + signalFormat);
}

async function parseRohdeSchwarzBin(buffer, filename, fileMap) {
    var metadata = rohdeSchwarzParseMetadata(buffer);
    var tags = metadata.tags;
    var signalFormat = rohdeSchwarzTagValue(tags, 'SignalFormat');
    var traceType = rohdeSchwarzStripPrefix(rohdeSchwarzTagValue(tags, 'TraceType'), 'eRS_TRACE_TYPE_');
    if (traceType !== 'NORMAL' && traceType !== 'AVERAGE') {
        throw new Error('Unsupported Rohde & Schwarz TraceType: ' + traceType);
    }

    var numberOfAcquisitions = rohdeSchwarzTagInt(tags, 'NumberOfAcquisitions');
    if (numberOfAcquisitions !== 1) {
        throw new Error(
            'Rohde & Schwarz multi-acquisition / history captures are not yet supported by wfmview.'
        );
    }

    var payloadFile = fileMap ? fileMap[rohdeSchwarzPayloadLookupName(filename)] : null;
    if (!payloadFile) {
        throw new Error(
            'Companion Rohde & Schwarz payload file not found. Select both ' +
            filename + ' and its matching .Wfm.bin file together.'
        );
    }

    var payloadBuffer = await readBrowserFileAsArrayBuffer(payloadFile);
    var raw = new RohdeSchwarzRtpWfmBin.RohdeSchwarzRtpWfmBin(new KaitaiStream(payloadBuffer), null, null);
    var expectedFormat = rohdeSchwarzExpectedFormatCode(signalFormat);
    if (raw.formatCode !== expectedFormat) {
        throw new Error(
            'Rohde & Schwarz payload header format code does not match its XML metadata.'
        );
    }

    var hardwareRecordLength = rohdeSchwarzTagInt(tags, 'SignalHardwareRecordLength');
    if (raw.recordLength !== hardwareRecordLength) {
        throw new Error(
            'Rohde & Schwarz payload header record length does not match its XML metadata.'
        );
    }

    var activeSources = rohdeSchwarzActiveSources(tags);
    if (!activeSources.length) {
        throw new Error('Rohde & Schwarz metadata does not enable any supported analog channels.');
    }

    var recordLength = rohdeSchwarzTagInt(tags, 'RecordLength');
    var leadingSamples = rohdeSchwarzTagInt(tags, 'LeadingSettlingSamples');
    var decoded = rohdeSchwarzDecodeSingleAcquisition(
        raw.payload,
        signalFormat,
        activeSources.length,
        hardwareRecordLength,
        leadingSamples,
        recordLength,
        activeSources,
        tags
    );
    var xDisplayRange = rohdeSchwarzTagFloat(tags, 'XStop') - rohdeSchwarzTagFloat(tags, 'XStart');
    var channels = [];

    for (var idx = 0; idx < activeSources.length; idx++) {
        var source = activeSources[idx];
        var volts = decoded.channelData[idx];
        var times = decoded.times ? new Float64Array(decoded.times) : new Float64Array(volts.length);
        if (!decoded.times) {
            for (var ti = 0; ti < volts.length; ti++) {
                times[ti] = decoded.xOrigin + ti * decoded.xIncrement;
            }
        }

        var channelNumber = source.slot + 1;
        var channelName = normalizedChannelName(rohdeSchwarzDisplayName(source.sourceName, source.slot), channelNumber);
        var verticalScale = Math.abs(rohdeSchwarzChannelVerticalScale(tags, source.xmlIndex));
        var verticalOffset = rohdeSchwarzChannelVerticalOffset(tags, source.xmlIndex);
        var secondsPerPoint = times.length > 1 ? times[1] - times[0] : decoded.xIncrement;

        channels.push({
            name: channelName,
            color: CH_COLORS[source.slot % CH_COLORS.length],
            times: times,
            volts: volts,
            raw: proxyRawFromCalibrated(volts),
            channelNumber: channelNumber,
            points: volts.length,
            coupling: 'unknown',
            voltPerDiv: verticalScale || 1,
            voltOffset: verticalOffset,
            probeValue: 1,
            inverted: false,
            timeScale: xDisplayRange > 0 ? xDisplayRange / 10 : volts.length * secondsPerPoint / 10,
            timeOffset: times.length ? times[0] : decoded.xOrigin,
            secondsPerPoint: secondsPerPoint,
        });
    }

    channels.sort(function(a, b) {
        return a.channelNumber - b.channelNumber;
    });

    return {
        format: 'Rohde & Schwarz BIN',
        fileModel: 'Rohde & Schwarz',
        serialNumber: '',
        userModel: 'Rohde & Schwarz',
        parserModel: 'rohde_schwarz_bin',
        firmware: metadata.root.getAttribute('FWVersion') || 'unknown',
        triggerInfo: null,
        channels: channels,
    };
}

function agilentAnalogBufferSuffix(bufferType, analogBufferCount) {
    if (analogBufferCount <= 1 && bufferType === 1) {
        return '';
    }
    if (bufferType === 2) {
        return ' max';
    }
    if (bufferType === 3) {
        return ' min';
    }
    if (bufferType === 1) {
        return ' data';
    }
    return ' buffer';
}

function parseAgilentBin(buffer) {
    var w = new AgilentAgxxBin.AgilentAgxxBin(new KaitaiStream(buffer), null, null);
    var channels = [];
    var fileModel = 'Keysight';
    var serialNumber = '';

    for (var wi = 0; wi < w.waveforms.length; wi++) {
        var wfm = w.waveforms[wi];
        var wh = wfm.wfmHeader;
        var waveformType = wh.waveformType;
        var analogBuffers = [];

        for (var bi = 0; bi < wfm.buffers.length; bi++) {
            var candidate = wfm.buffers[bi];
            var candidateHeader = candidate.dataHeader;
            var candidateType = candidateHeader.bufferType;

            if (waveformType === 6 || candidateType === 5 || candidateType === 6) {
                continue;
            }
            if (candidateType === 4) {
                continue;
            }
            if (candidateHeader.bytesPerPoint !== 4 || candidateType < 1 || candidateType > 3) {
                throw new Error(
                    'Unsupported Agilent/Keysight waveform buffer ' +
                    '(bufferType=' + candidateType + ', bytesPerPoint=' + candidateHeader.bytesPerPoint + ').'
                );
            }
            analogBuffers.push(candidate);
        }

        if (!analogBuffers.length) {
            continue;
        }

        var frameParts = splitFrameString(wh.frameString);
        if (frameParts.model) {
            fileModel = frameParts.model;
        }
        if (frameParts.serial) {
            serialNumber = frameParts.serial;
        }

        var fallbackChannel = channels.length + 1;
        var channelNumber = channelNumberFromName(wh.waveformLabel, fallbackChannel);
        var normalizedName = normalizedChannelName(wh.waveformLabel, channelNumber);
        var segmentSuffix = '';
        var absoluteOrigin = wh.xOrigin;
        if (wh.segmentIndex || Math.abs(wh.timeTag) > 1e-15) {
            segmentSuffix = ' S' + (wh.segmentIndex || '?');
            absoluteOrigin += wh.timeTag;
        }

        for (bi = 0; bi < analogBuffers.length; bi++) {
            var analogBuffer = analogBuffers[bi];
            var bufferHeader = analogBuffer.dataHeader;
            var bufferType = bufferHeader.bufferType;
            var dataRaw = analogBuffer.dataRaw;
            var n = wh.nPts;
            var dv = new DataView(dataRaw.buffer, dataRaw.byteOffset, dataRaw.byteLength);
            var times = new Float64Array(n);
            var volts = new Float64Array(n);
            var vMin = Infinity;
            var vMax = -Infinity;

            for (var i = 0; i < n; i++) {
                times[i] = absoluteOrigin + i * wh.xIncrement;
                var v = dv.getFloat32(i * 4, true);
                volts[i] = v;
                if (v < vMin) {
                    vMin = v;
                }
                if (v > vMax) {
                    vMax = v;
                }
            }

            channels.push({
                name: normalizedName + segmentSuffix + agilentAnalogBufferSuffix(bufferType, analogBuffers.length),
                color: CH_COLORS[(channelNumber - 1) % CH_COLORS.length],
                times: times,
                volts: volts,
                raw: proxyRawFromCalibrated(volts),
                channelNumber: channelNumber,
                points: n,
                coupling: 'unknown',
                voltPerDiv: vMax > vMin ? (vMax - vMin) / 8 : 1,
                voltOffset: 0,
                probeValue: 1,
                inverted: false,
                timeScale: wh.xDisplayRange > 0 ? wh.xDisplayRange / 10 : n * wh.xIncrement / 10,
                timeOffset: absoluteOrigin,
                secondsPerPoint: wh.xIncrement,
            });
        }
    }

    if (!channels.length) {
        throw new Error('No supported analog waveform records were found in this Agilent/Keysight capture.');
    }

    channels.sort(function(a, b) {
        return a.channelNumber - b.channelNumber;
    });

    return {
        format: 'Agilent / Keysight BIN',
        fileModel: fileModel,
        serialNumber: serialNumber,
        userModel: 'Keysight',
        parserModel: 'agilent_bin',
        firmware: 'unknown',
        triggerInfo: null,
        channels: channels,
    };
}

async function parseDhoWfm(buffer) {
    if (buffer.byteLength < DHO_FILE_HEADER_SIZE + DHO_BLOCK_HEADER_SIZE) {
        throw new Error('File too small to be a valid DHO .wfm file.');
    }

    var parsedBlocks = await parseDhoBlocks(buffer);
    if (!parsedBlocks.blocks.length) {
        throw new Error('No valid metadata blocks found in DHO .wfm file.');
    }

    var extracted = extractDhoVoltCalibration(parsedBlocks.blocks);
    var calibration = extracted.calibration;
    var calibrationKeys = Object.keys(calibration);
    if (!calibrationKeys.length) {
        throw new Error('Could not extract DHO .wfm voltage calibration.');
    }

    var dataSection = findDhoDataSection(buffer, parsedBlocks.blocksEnd, extracted.isDho800);
    if (!dataSection) {
        throw new Error('Could not locate DHO .wfm sample data section.');
    }

    var requiredBytes = dataSection.dataStart + dataSection.nPts * dataSection.nChannels * 2;
    if (requiredBytes > buffer.byteLength) {
        throw new Error('DHO .wfm data section is truncated.');
    }

    var defaultCal = calibration[1] || calibration[calibrationKeys[0]];
    var channels = [];
    var fileModel = parseDhoModel(parsedBlocks.blocks, extracted.isDho800 ? 'DHO800' : 'DHO1000');
    var dv = new DataView(buffer);

    for (var ci = 0; ci < dataSection.nChannels; ci++) {
        var chNum = ci + 1;
        var cal = calibration[chNum] || defaultCal;
        var raw = new Uint8Array(dataSection.nPts);
        var times = new Float64Array(dataSection.nPts);
        var volts = new Float64Array(dataSection.nPts);

        for (var i = 0; i < dataSection.nPts; i++) {
            var raw16 = dv.getUint16(
                dataSection.dataStart + 2 * (ci + i * dataSection.nChannels),
                true
            );
            raw[i] = raw16 >> 8;
            times[i] = dataSection.xOrigin + i * dataSection.xIncrement;
            volts[i] = cal.scale * raw16 + cal.offset;
        }

        channels.push({
            name: 'CH' + chNum,
            color: CH_COLORS[ci % CH_COLORS.length],
            times: times,
            volts: volts,
            raw: raw,
            channelNumber: chNum,
            points: dataSection.nPts,
            coupling: 'DC',
            voltPerDiv: Math.abs(cal.scale * 65536 / 8),
            voltOffset: cal.vCenter,
            probeValue: 1,
            inverted: false,
            timeScale: dataSection.nPts * dataSection.xIncrement / 10,
            timeOffset: 0,
            secondsPerPoint: dataSection.xIncrement,
        });
    }

    var family = dhoFamilyLabel(fileModel, extracted.isDho800 ? 'DHO800' : 'DHO1000');
    return {
        format: family,
        fileModel: fileModel,
        userModel: 'DHO',
        parserModel: 'wfmdho1000',
        firmware: 'unknown',
        triggerInfo: null,
        channels: channels,
    };
}

function parseDhoBin(buffer) {
    var w = new RigolDho8001000Bin.RigolDho8001000Bin(new KaitaiStream(buffer), null, null);
    var channels = [];
    var fileModel = 'DHO1000';
    for (var wi = 0; wi < w.waveforms.length; wi++) {
        var wfm = w.waveforms[wi];
        if (wfm.dataHeader.bufferType !== 1) {
            continue;
        }
        var wh = wfm.wfmHeader;
        var vals = wfm.samples.values;
        var n = vals.length;
        var times = new Float64Array(n);
        var volts = new Float64Array(n);
        var vMin = Infinity;
        var vMax = -Infinity;
        for (var i = 0; i < n; i++) {
            times[i] = wh.t0 + i * wh.xIncrement;
            volts[i] = vals[i];
            if (vals[i] < vMin) {
                vMin = vals[i];
            }
            if (vals[i] > vMax) {
                vMax = vals[i];
            }
        }
        fileModel = wh.model || fileModel;
        channels.push({
            name: wh.channelName || ('CH' + (channels.length + 1)),
            color: CH_COLORS[channels.length % CH_COLORS.length],
            times: times,
            volts: volts,
            raw: proxyRawFromDhoVolts(vals),
            channelNumber: channelNumberFromName(wh.channelName, channels.length + 1),
            points: n,
            coupling: 'unknown',
            voltPerDiv: vMax > vMin ? (vMax - vMin) / 8 : 1,
            voltOffset: 0,
            probeValue: 1,
            inverted: false,
            timeScale: wh.xDisplayRange / 10,
            timeOffset: 0,
            secondsPerPoint: wh.xIncrement,
        });
    }
    var family = dhoFamilyLabel(fileModel, 'DHO1000');
    return {
        format: family + ' (BIN)',
        fileModel: fileModel,
        userModel: 'DHO',
        parserModel: 'dho1000',
        firmware: 'unknown',
        triggerInfo: null,
        channels: channels,
    };
}

function niceStep(rawStep) {
    if (rawStep <= 0) {
        return 1;
    }
    var exp = Math.floor(Math.log10(rawStep));
    var frac = rawStep / Math.pow(10, exp);
    return (frac < 1.5 ? 1 : frac < 3.5 ? 2 : frac < 7.5 ? 5 : 10) * Math.pow(10, exp);
}

function niceAxis(dataMin, dataMax, targetDivs) {
    if (dataMin === dataMax) {
        dataMin -= 1;
        dataMax += 1;
    }
    var step = niceStep((dataMax - dataMin) / targetDivs);
    var axMin = Math.floor(dataMin / step) * step;
    var axMax = Math.ceil(dataMax / step) * step;
    return { min: axMin, max: axMax, step: step, count: Math.round((axMax - axMin) / step) };
}

function axisRangeIsUsable(min, max) {
    return Number.isFinite(min) &&
        Number.isFinite(max) &&
        max > min;
}

function graphBoundsAreUsable(bounds) {
    return bounds &&
        axisRangeIsUsable(bounds.tMin, bounds.tMax) &&
        axisRangeIsUsable(bounds.vMin, bounds.vMax);
}

function collectChannelExtents(channels) {
    var tMin = Infinity;
    var tMax = -Infinity;
    var vMin = Infinity;
    var vMax = -Infinity;

    channels.forEach(function(ch) {
        for (var i = 0; i < ch.times.length; i++) {
            if (ch.times[i] < tMin) {
                tMin = ch.times[i];
            }
            if (ch.times[i] > tMax) {
                tMax = ch.times[i];
            }
            if (ch.volts[i] < vMin) {
                vMin = ch.volts[i];
            }
            if (ch.volts[i] > vMax) {
                vMax = ch.volts[i];
            }
        }
    });

    if (!isFinite(tMin)) {
        tMin = -1;
        tMax = 1;
    }
    if (!isFinite(vMin)) {
        vMin = -1;
        vMax = 1;
    }

    return { tMin: tMin, tMax: tMax, vMin: vMin, vMax: vMax };
}

function collectVisibleVoltageExtents(channels, tMin, tMax) {
    var vMin = Infinity;
    var vMax = -Infinity;

    channels.forEach(function(ch) {
        for (var i = 0; i < ch.times.length; i++) {
            var t = ch.times[i];
            if (t < tMin || t > tMax) {
                continue;
            }
            if (ch.volts[i] < vMin) {
                vMin = ch.volts[i];
            }
            if (ch.volts[i] > vMax) {
                vMax = ch.volts[i];
            }
        }
    });

    if (!Number.isFinite(vMin) || !Number.isFinite(vMax)) {
        return null;
    }

    return { vMin: vMin, vMax: vMax };
}

function computeAutoVerticalBounds(vMin, vMax) {
    var paddedVMin = vMin;
    var paddedVMax = vMax;
    var vSpan = paddedVMax - paddedVMin || 1;
    paddedVMin -= vSpan * 0.05;
    paddedVMax += vSpan * 0.05;

    var vAx = niceAxis(paddedVMin, paddedVMax, 8);
    return {
        vMin: vAx.min,
        vMax: vAx.max,
        vAx: vAx,
    };
}

function computeExactAxis(min, max, targetDivs) {
    var step = niceStep((max - min) / targetDivs);
    return {
        min: min,
        max: max,
        step: step,
        count: Math.max(1, Math.round((max - min) / step)),
    };
}

function resolveGraphBounds(channels) {
    var extents = collectChannelExtents(channels);
    var tManual = graphAxisModes.t === 'manual' && axisRangeIsUsable(graphManualBounds.tMin, graphManualBounds.tMax);
    var vManual = graphAxisModes.v === 'manual' && axisRangeIsUsable(graphManualBounds.vMin, graphManualBounds.vMax);
    var tMin;
    var tMax;
    var vMin;
    var vMax;
    var tAx;
    var vAx;

    if (tManual) {
        tMin = graphManualBounds.tMin;
        tMax = graphManualBounds.tMax;
        tAx = computeExactAxis(tMin, tMax, 10);
    } else {
        tAx = niceAxis(extents.tMin, extents.tMax, 10);
        tMin = tAx.min;
        tMax = tAx.max;
    }

    if (vManual) {
        vMin = graphManualBounds.vMin;
        vMax = graphManualBounds.vMax;
        vAx = computeExactAxis(vMin, vMax, 8);
    } else {
        var visibleVoltageExtents = tManual ? collectVisibleVoltageExtents(channels, tMin, tMax) : null;
        var voltageExtents = visibleVoltageExtents || { vMin: extents.vMin, vMax: extents.vMax };
        var autoVertical = computeAutoVerticalBounds(voltageExtents.vMin, voltageExtents.vMax);
        vMin = autoVertical.vMin;
        vMax = autoVertical.vMax;
        vAx = autoVertical.vAx;
    }

    return {
        tMin: tMin,
        tMax: tMax,
        vMin: vMin,
        vMax: vMax,
        tAx: tAx,
        vAx: vAx,
    };
}

function buildAxisTickValues(axis, subdivisions) {
    var step = axis.step / subdivisions;
    if (!axisRangeIsUsable(axis.min, axis.max) || !Number.isFinite(step) || step <= 0) {
        return [];
    }

    var epsilon = step * 1e-9;
    var startIndex = Math.ceil((axis.min - epsilon) / step);
    var endIndex = Math.floor((axis.max + epsilon) / step);
    var values = [];

    for (var i = startIndex; i <= endIndex; i++) {
        var value = i * step;
        if (Math.abs(value) < epsilon) {
            value = 0;
        }
        values.push(value);
    }

    return values;
}

function numbersAreClose(a, b) {
    var scale = Math.max(1, Math.abs(a), Math.abs(b));
    return Math.abs(a - b) <= scale * 1e-9;
}

function axisRangesMatch(minA, maxA, minB, maxB) {
    return numbersAreClose(minA, minB) && numbersAreClose(maxA, maxB);
}

function countAxisLabelDecimals(step) {
    var abs = Math.abs(step);
    if (!Number.isFinite(abs) || abs === 0) {
        return 0;
    }
    for (var decimals = 0; decimals < 9; decimals++) {
        var scaled = abs * Math.pow(10, decimals);
        if (numbersAreClose(scaled, Math.round(scaled))) {
            return decimals;
        }
    }
    return 9;
}

function trimFixedNumber(value, decimals) {
    var text = value.toFixed(Math.max(0, decimals));
    text = text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
    if (text === '-0') {
        return '0';
    }
    return text;
}

function createAxisLabelFormatter(axis, unit) {
    var maxAbs = Math.max(Math.abs(axis.min), Math.abs(axis.max), Math.abs(axis.step));
    var exponent = 0;
    var prefixes = {
        '-12': 'p',
        '-9': 'n',
        '-6': '\u00b5',
        '-3': 'm',
        '0': '',
        '3': 'k',
        '6': 'M',
        '9': 'G',
        '12': 'T',
    };
    if (Number.isFinite(maxAbs) && maxAbs > 0) {
        exponent = Math.floor(Math.log10(maxAbs) / 3) * 3;
        exponent = Math.max(-12, Math.min(12, exponent));
    }
    var divisor = Math.pow(10, exponent);
    var prefix = prefixes[String(exponent)] || '';
    var decimals = countAxisLabelDecimals(axis.step / divisor);

    function formatNumber(value) {
        var scaled = value / divisor;
        if (Math.abs(scaled) < Math.pow(10, -decimals) / 2) {
            scaled = 0;
        }
        return trimFixedNumber(scaled, decimals);
    }

    return {
        prefix: prefix,
        unit: unit,
        formatNumber: formatNumber,
        formatWithUnit: function(value) {
            return formatNumber(value) + prefix + unit;
        },
    };
}

function sharedChannelUnit(channels) {
    var unit = '';
    for (var i = 0; i < (channels || []).length; i++) {
        var channel = channels[i];
        if (!channel || channel.kind === 'digital') {
            continue;
        }
        var channelUnit = channel.unit || 'V';
        if (!unit) {
            unit = channelUnit;
        } else if (unit !== channelUnit) {
            // One vertical axis cannot label mixed units, so label neither.
            return '';
        }
    }
    return unit || 'V';
}

var AXIS_TITLES = { V: 'Voltage', A: 'Current', W: 'Power' };

function axisTitleForUnit(unit) {
    return AXIS_TITLES[unit] || 'Amplitude';
}

function axisTitleText(label, formatter) {
    return label + ' [' + formatter.prefix + formatter.unit + ']';
}

function currentPlotTheme() {
    if (lightMode) {
        return {
            background: '#ffffff',
            minorGrid: '#8f8f8f',
            majorGrid: '#4f4f4f',
            frame: '#202020',
            labels: '#000000',
            brand: '#202020',
            legendFill: '#f4f4f4',
            legendFillOpacity: 0.92,
            legendStroke: '#5f5f5f',
            legendStrokeOpacity: 0.8,
            legendText: '#111111',
        };
    }
    return {
        background: '#000000',
        minorGrid: '#1a1a1a',
        majorGrid: '#2a2a2a',
        frame: '#666666',
        labels: '#8a8a8a',
        brand: '#7c7c7c',
        legendFill: '#0c0c0c',
        legendFillOpacity: 0.78,
        legendStroke: '#a0a0a0',
        legendStrokeOpacity: 0.4,
        legendText: '#dcdcdc',
    };
}

function legendEntries(channels) {
    return channels.map(function(ch) {
        return {
            color: ch.color,
            lineDash: traceDashArray(ch),
            lineCap: traceLineCap(ch),
            label: ch.legendLabel || ch.displayName || ch.name,
        };
    });
}

function drawLegendCanvas(ctx, channels, plotX, plotY) {
    if (!showLegend || !channels.length) {
        return;
    }

    var entries = legendEntries(channels);
    var theme = currentPlotTheme();
    var fontPx = 14;
    var lineHeight = 18;
    var swatchWidth = 22;
    var padX = 10;
    var padY = 8;
    var gap = 8;
    var maxLabelWidth = 0;

    ctx.save();
    ctx.font = fontPx + 'px monospace';
    entries.forEach(function(entry) {
        maxLabelWidth = Math.max(maxLabelWidth, ctx.measureText(entry.label).width);
    });

    var boxWidth = padX * 2 + swatchWidth + gap + maxLabelWidth;
    var boxHeight = padY * 2 + entries.length * lineHeight;
    var boxX = plotX + 10;
    var boxY = plotY + 10;

    ctx.fillStyle = theme.legendFill;
    ctx.globalAlpha = theme.legendFillOpacity;
    ctx.strokeStyle = theme.legendStroke;
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.fillRect(boxX, boxY, boxWidth, boxHeight);
    ctx.globalAlpha = theme.legendStrokeOpacity;
    ctx.strokeRect(boxX + 0.5, boxY + 0.5, boxWidth - 1, boxHeight - 1);
    ctx.globalAlpha = 1;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    entries.forEach(function(entry, index) {
        var y = boxY + padY + index * lineHeight + lineHeight / 2;
        ctx.strokeStyle = entry.color;
        ctx.lineWidth = 2;
        ctx.lineCap = entry.lineCap;
        ctx.setLineDash(entry.lineDash);
        ctx.beginPath();
        ctx.moveTo(boxX + padX, y);
        ctx.lineTo(boxX + padX + swatchWidth, y);
        ctx.stroke();
        ctx.fillStyle = theme.legendText;
        ctx.fillText(entry.label, boxX + padX + swatchWidth + gap, y);
    });
    ctx.restore();
}

function drawLegendSvg(channels, plotX, plotY, fx, esc) {
    if (!showLegend || !channels.length) {
        return [];
    }

    var entries = legendEntries(channels);
    var theme = currentPlotTheme();
    var fontPx = 14;
    var lineHeight = 18;
    var swatchWidth = 22;
    var padX = 10;
    var padY = 8;
    var maxLabelChars = 0;
    var out = [];

    entries.forEach(function(entry) {
        maxLabelChars = Math.max(maxLabelChars, entry.label.length);
    });

    var approxCharWidth = fontPx * 0.62;
    var boxWidth = padX * 2 + swatchWidth + 8 + maxLabelChars * approxCharWidth;
    var boxHeight = padY * 2 + entries.length * lineHeight;
    var boxX = plotX + 10;
    var boxY = plotY + 10;

    out.push('<g class="legend">');
    out.push('<rect x="' + fx(boxX) + '" y="' + fx(boxY) + '" width="' + fx(boxWidth) + '" height="' + fx(boxHeight) + '" fill="' + theme.legendFill + '" fill-opacity="' + theme.legendFillOpacity + '" stroke="' + theme.legendStroke + '" stroke-opacity="' + theme.legendStrokeOpacity + '" stroke-width="1"/>');
    entries.forEach(function(entry, index) {
        var y = boxY + padY + index * lineHeight + lineHeight / 2;
        out.push('<line x1="' + fx(boxX + padX) + '" y1="' + fx(y) + '" x2="' + fx(boxX + padX + swatchWidth) + '" y2="' + fx(y) + '" stroke="' + esc(entry.color) + '" stroke-width="2" stroke-linecap="' + entry.lineCap + '"' + (traceSvgDash(entry) ? ' stroke-dasharray="' + traceSvgDash(entry) + '"' : '') + '/>');
        out.push('<text x="' + fx(boxX + padX + swatchWidth + 8) + '" y="' + fx(y) + '" fill="' + theme.legendText + '" text-anchor="start" dominant-baseline="middle" font-size="' + fontPx + 'px">' + esc(entry.label) + '</text>');
    });
    out.push('</g>');
    return out;
}

function buildDisplayedTimeTicks(ticks, skip) {
    var displayed = [];
    ticks.forEach(function(tick, index) {
        if (index % skip === 0) {
            displayed.push(tick);
        }
    });
    if (ticks.length) {
        var lastTick = ticks[ticks.length - 1];
        if (!displayed.length || !numbersAreClose(displayed[displayed.length - 1], lastTick)) {
            displayed.push(lastTick);
        }
    }
    return displayed;
}

function clampCanvasLabelX(ctx, x, text, width) {
    var halfWidth = ctx.measureText(text).width / 2;
    return Math.min(Math.max(x, halfWidth + 4), width - halfWidth - 4);
}

function clampSvgLabelX(x, text, width) {
    var halfWidth = text.length * FONT_PX * 0.3;
    return Math.min(Math.max(x, halfWidth + 4), width - halfWidth - 4);
}

function formatAxisInputValue(value, unit) {
    if (!Number.isFinite(value)) {
        return '';
    }
    if (value === 0) {
        return '0' + unit;
    }
    var abs = Math.abs(value);
    var exponent = Math.floor(Math.log10(abs) / 3) * 3;
    if (exponent < -12 || exponent > 12) {
        return value.toExponential(6) + unit;
    }
    var suffixes = {
        '-12': 'p',
        '-9': 'n',
        '-6': '\u00b5',
        '-3': 'm',
        '0': '',
        '3': 'k',
        '6': 'M',
        '9': 'G',
        '12': 'T',
    };
    var scaled = value / Math.pow(10, exponent);
    var text = Number(scaled.toPrecision(6));
    if (Math.abs(text) >= 1000 && exponent < 12) {
        exponent += 3;
        text /= 1000;
    }
    return text.toString() + suffixes[String(exponent)] + unit;
}

function stripAxisInputUnit(text, unit) {
    var value = String(text || '').trim();
    if (!value) {
        return value;
    }

    if (unit === 's') {
        return value.replace(/\s*(?:s|sec|second|seconds)\s*$/i, '');
    }
    if (unit === 'V') {
        return value.replace(/\s*(?:v|volt|volts)\s*$/i, '');
    }
    return value;
}

function parseAxisInputValue(text, unit) {
    var value = String(text || '').trim();
    if (!value) {
        return NaN;
    }
    value = stripAxisInputUnit(value, unit);

    var direct = Number(value);
    if (Number.isFinite(direct)) {
        return direct;
    }

    var match = value.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([pnumkKMGT]|[u\u00b5\u03bc])?$/);
    if (!match) {
        return NaN;
    }

    var base = Number(match[1]);
    if (!Number.isFinite(base)) {
        return NaN;
    }

    var suffix = match[2];
    var scale = 1;
    switch (suffix) {
    case 'p':
        scale = 1e-12;
        break;
    case 'n':
        scale = 1e-9;
        break;
    case 'u':
    case '\u00b5':
    case '\u03bc':
        scale = 1e-6;
        break;
    case 'm':
        scale = 1e-3;
        break;
    case 'k':
    case 'K':
        scale = 1e3;
        break;
    case 'M':
        scale = 1e6;
        break;
    case 'G':
        scale = 1e9;
        break;
    case 'T':
        scale = 1e12;
        break;
    default:
        return NaN;
    }

    return base * scale;
}

function syncAxisInputs(bounds, enabled) {
    [axisTminInput, axisTmaxInput, axisVminInput, axisVmaxInput].forEach(function(input) {
        input.disabled = !enabled;
    });
    axisResetBtn.disabled = !enabled;

    if (!bounds) {
        axisTminInput.value = '';
        axisTmaxInput.value = '';
        axisVminInput.value = '';
        axisVmaxInput.value = '';
        return;
    }

    axisTminInput.value = formatAxisInputValue(bounds.tMin, 's');
    axisTmaxInput.value = formatAxisInputValue(bounds.tMax, 's');
    axisVminInput.value = formatAxisInputValue(bounds.vMin, 'V');
    axisVmaxInput.value = formatAxisInputValue(bounds.vMax, 'V');
}

function render(result) {
    var canvas = document.getElementById('scope');
    var W = canvas.offsetWidth || 800;
    var H = canvas.offsetHeight || 480;
    canvas.width = W;
    canvas.height = H;

    var ctx = canvas.getContext('2d');
    var ml = M.l;
    var mr = M.r;
    var mt = M.t;
    var mb = M.b;
    var pw = W - ml - mr;
    var ph = H - mt - mb;
    var bounds = result.bounds || resolveGraphBounds(result.channels);
    var tAx = bounds.tAx;
    var vAx = bounds.vAx;
    var tMinorTicks = buildAxisTickValues(tAx, 5);
    var vMinorTicks = buildAxisTickValues(vAx, 5);
    var tMajorTicks = buildAxisTickValues(tAx, 1);
    var vMajorTicks = buildAxisTickValues(vAx, 1);
    var vUnit = sharedChannelUnit(result.channels);
    var tLabelFormatter = createAxisLabelFormatter(tAx, 's');
    var vLabelFormatter = createAxisLabelFormatter(vAx, vUnit);
    var tAxisTitle = axisTitleText('Time', tLabelFormatter);
    var vAxisTitle = axisTitleText(axisTitleForUnit(vUnit), vLabelFormatter);
    var theme = currentPlotTheme();

    function xOf(t) {
        return ml + (t - tAx.min) / (tAx.max - tAx.min) * pw;
    }

    function yOf(v) {
        return mt + (vAx.max - v) / (vAx.max - vAx.min) * ph;
    }

    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, W, H);

    function vline(x) {
        var cx = Math.round(x) + 0.5;
        ctx.beginPath();
        ctx.moveTo(cx, mt);
        ctx.lineTo(cx, mt + ph);
        ctx.stroke();
    }

    function hline(y) {
        var cy = Math.round(y) + 0.5;
        ctx.beginPath();
        ctx.moveTo(ml, cy);
        ctx.lineTo(ml + pw, cy);
        ctx.stroke();
    }

    if (showFineGrid) {
        ctx.lineWidth = 0.5;
        ctx.strokeStyle = theme.minorGrid;
        tMinorTicks.forEach(function(tick) {
            vline(xOf(tick));
        });
        vMinorTicks.forEach(function(tick) {
            hline(yOf(tick));
        });
    }

    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.majorGrid;
    tMajorTicks.forEach(function(tick) {
        vline(xOf(tick));
    });
    vMajorTicks.forEach(function(tick) {
        hline(yOf(tick));
    });

    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.frame;
    ctx.strokeRect(ml + 0.5, mt + 0.5, pw, ph);

    ctx.fillStyle = theme.labels;
    ctx.font = FONT_PX + 'px monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    vMajorTicks.forEach(function(v) {
        var y = yOf(v);
        if (y >= mt - 2 && y <= mt + ph + 2) {
            var yLabel = vLabelFormatter.formatNumber(v);
            ctx.fillText(yLabel, ml - 6, y);
        }
    });

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    var tPixPerDiv = pw * tAx.step / (tAx.max - tAx.min);
    var tLabelSkip = Math.max(1, Math.ceil(FONT_PX * 7 / Math.max(tPixPerDiv, 1)));
    var tDisplayedTicks = buildDisplayedTimeTicks(tMajorTicks, tLabelSkip);
    tDisplayedTicks.forEach(function(tick) {
        var tLabel = tLabelFormatter.formatNumber(tick);
        var labelX = clampCanvasLabelX(ctx, xOf(tick), tLabel, W);
        ctx.fillText(tLabel, labelX, mt + ph + 6);
    });

    ctx.fillStyle = theme.labels;
    ctx.font = FONT_PX + 'px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(tAxisTitle, ml + pw / 2, H - 24);

    ctx.save();
    ctx.translate(28, mt + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(vAxisTitle, 0, 0);
    ctx.restore();

    var maxPts = pw * 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ml, mt, pw, ph);
    ctx.clip();
    result.channels.forEach(function(ch) {
        var vertices = channelPlotVertices(ch, xOf, yOf, maxPts);
        if (!vertices.length) {
            return;
        }
        ctx.strokeStyle = ch.color;
        ctx.lineWidth = 1.5;
        ctx.lineCap = traceLineCap(ch);
        ctx.lineJoin = 'round';
        ctx.setLineDash(traceDashArray(ch));
        ctx.beginPath();
        for (var i = 0; i < vertices.length; i++) {
            if (i === 0) {
                ctx.moveTo(vertices[i][0], vertices[i][1]);
            } else {
                ctx.lineTo(vertices[i][0], vertices[i][1]);
            }
        }
        ctx.stroke();
    });
    ctx.restore();

    drawLegendCanvas(ctx, result.channels, ml, mt);

    ctx.fillStyle = theme.brand;
    ctx.font = '14px monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(GRAPH_BRAND, ml + pw - 8, mt + 6);

}

function renderToSVG(result) {
    var W = 1200;
    var H = 700;
    var ml = M.l;
    var mr = M.r;
    var mt = M.t;
    var mb = M.b;
    var pw = W - ml - mr;
    var ph = H - mt - mb;
    var bounds = result.bounds || resolveGraphBounds(result.channels);
    var tAx = bounds.tAx;
    var vAx = bounds.vAx;
    var tMinorTicks = buildAxisTickValues(tAx, 5);
    var vMinorTicks = buildAxisTickValues(vAx, 5);
    var tMajorTicks = buildAxisTickValues(tAx, 1);
    var vMajorTicks = buildAxisTickValues(vAx, 1);
    var vUnit = sharedChannelUnit(result.channels);
    var tLabelFormatter = createAxisLabelFormatter(tAx, 's');
    var vLabelFormatter = createAxisLabelFormatter(vAx, vUnit);
    var tAxisTitle = axisTitleText('Time', tLabelFormatter);
    var vAxisTitle = axisTitleText(axisTitleForUnit(vUnit), vLabelFormatter);
    var theme = currentPlotTheme();

    function xOf(t) {
        return ml + (t - tAx.min) / (tAx.max - tAx.min) * pw;
    }

    function yOf(v) {
        return mt + (vAx.max - v) / (vAx.max - vAx.min) * ph;
    }

    function fx(n) {
        return n.toFixed(2);
    }

    function esc(s) {
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    var o = [];
    o.push('<?xml version="1.0" encoding="UTF-8"?>');
    o.push('<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" font-family="monospace" font-size="' + FONT_PX + 'px">');
    o.push('<rect width="100%" height="100%" fill="' + theme.background + '"/>');
    o.push('<defs><clipPath id="plot-clip"><rect x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '"/></clipPath></defs>');

    if (showFineGrid) {
        tMinorTicks.forEach(function(tick) {
            var x = xOf(tick);
            o.push('<line x1="' + fx(x) + '" y1="' + mt + '" x2="' + fx(x) + '" y2="' + (mt + ph) + '" stroke="' + theme.minorGrid + '" stroke-width="0.5"/>');
        });
        vMinorTicks.forEach(function(tick) {
            var y = yOf(tick);
            o.push('<line x1="' + ml + '" y1="' + fx(y) + '" x2="' + (ml + pw) + '" y2="' + fx(y) + '" stroke="' + theme.minorGrid + '" stroke-width="0.5"/>');
        });
    }
    tMajorTicks.forEach(function(tick) {
        var majorX = xOf(tick);
        o.push('<line x1="' + fx(majorX) + '" y1="' + mt + '" x2="' + fx(majorX) + '" y2="' + (mt + ph) + '" stroke="' + theme.majorGrid + '" stroke-width="1"/>');
    });
    vMajorTicks.forEach(function(tick) {
        var majorY = yOf(tick);
        o.push('<line x1="' + ml + '" y1="' + fx(majorY) + '" x2="' + (ml + pw) + '" y2="' + fx(majorY) + '" stroke="' + theme.majorGrid + '" stroke-width="1"/>');
    });
    o.push('<rect x="' + (ml + 0.5) + '" y="' + (mt + 0.5) + '" width="' + pw + '" height="' + ph + '" fill="none" stroke="' + theme.frame + '" stroke-width="1"/>');

    vMajorTicks.forEach(function(v) {
        var labelY = yOf(v);
        if (labelY >= mt - 2 && labelY <= mt + ph + 2) {
            var yLabel = vLabelFormatter.formatNumber(v);
            o.push('<text x="' + (ml - 6) + '" y="' + fx(labelY) + '" fill="' + theme.labels + '" text-anchor="end" dominant-baseline="middle">' + esc(yLabel) + '</text>');
        }
    });

    var tPixPerDiv = pw * tAx.step / (tAx.max - tAx.min);
    var tLabelSkip = Math.max(1, Math.ceil(FONT_PX * 7 / Math.max(tPixPerDiv, 1)));
    var tDisplayedTicks = buildDisplayedTimeTicks(tMajorTicks, tLabelSkip);
    tDisplayedTicks.forEach(function(tick) {
        var tLabel = tLabelFormatter.formatNumber(tick);
        var labelX = clampSvgLabelX(xOf(tick), tLabel, W);
        o.push('<text x="' + fx(labelX) + '" y="' + (mt + ph + 6 + FONT_PX) + '" fill="' + theme.labels + '" text-anchor="middle">' + esc(tLabel) + '</text>');
    });

    o.push('<text x="' + fx(ml + pw / 2) + '" y="' + fx(H - 24 + FONT_PX) + '" fill="' + theme.labels + '" text-anchor="middle" font-size="' + FONT_PX + 'px">' + esc(tAxisTitle) + '</text>');
    o.push('<text x="28" y="' + fx(mt + ph / 2) + '" fill="' + theme.labels + '" text-anchor="middle" dominant-baseline="hanging" font-size="' + FONT_PX + 'px" transform="rotate(-90 28 ' + fx(mt + ph / 2) + ')">' + esc(vAxisTitle) + '</text>');

    var maxPts = pw * 2;
    o.push('<g clip-path="url(#plot-clip)">');
    result.channels.forEach(function(ch) {
        var vertices = channelPlotVertices(ch, xOf, yOf, maxPts);
        if (!vertices.length) {
            return;
        }
        var pts = [];
        for (var i = 0; i < vertices.length; i++) {
            pts.push(fx(vertices[i][0]) + ',' + fx(vertices[i][1]));
        }
        o.push('<polyline points="' + pts.join(' ') + '" fill="none" stroke="' + ch.color + '" stroke-width="1.5" stroke-linecap="' + traceLineCap(ch) + '" stroke-linejoin="round"' + (traceSvgDash(ch) ? ' stroke-dasharray="' + traceSvgDash(ch) + '"' : '') + '/>');
    });
    o.push('</g>');
    drawLegendSvg(result.channels, ml, mt, fx, esc).forEach(function(item) {
        o.push(item);
    });
    o.push('<text x="' + fx(ml + pw - 8) + '" y="' + fx(mt + 20) + '" fill="' + theme.brand + '" text-anchor="end" font-size="14px">' + esc(GRAPH_BRAND) + '</text>');

    o.push('</svg>');
    return o.join('\n');
}

function bestScaleJS(number) {
    var abs = Math.abs(number);
    if (abs === 0) {
        return [1, ''];
    }
    if (abs < 9.9999999e-10) {
        return [1e12, 'p'];
    }
    if (abs < 9.9999999e-7) {
        return [1e9, 'n'];
    }
    if (abs < 9.9999999e-4) {
        return [1e6, '\u00b5'];
    }
    if (abs < 9.9999999e-1) {
        return [1e3, 'm'];
    }
    if (abs < 9.9999999e2) {
        return [1, ''];
    }
    if (abs < 9.9999999e5) {
        return [1e-3, 'k'];
    }
    return [1e-9, 'G'];
}

function triggerDownload(data, filename, mime) {
    var blob = new Blob([data], { type: mime });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function() {
        URL.revokeObjectURL(url);
    }, 1000);
}

function formatExportFloat(value) {
    if (!Number.isFinite(value)) {
        return String(value);
    }
    return Number.parseFloat(value.toPrecision(17)).toString();
}

function sanitizeExportName(name, used) {
    var sanitized = String(name || '').replace(/[^0-9A-Za-z_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!sanitized) {
        sanitized = 'signal';
    }
    if (/^[0-9]/.test(sanitized)) {
        sanitized = 'signal_' + sanitized;
    }
    if (sanitized === 'time' || sanitized === 'start' || sanitized === 'increment') {
        sanitized += '_channel';
    }
    var base = sanitized;
    var suffix = 1;
    while (used[sanitized]) {
        sanitized = base + '_' + suffix;
        suffix += 1;
    }
    return sanitized;
}

function buildExportArrayBundle(entry) {
    var chs = getVisibleChannelsForEntry(entry);
    if (!chs.length) {
        return null;
    }
    var npts = Math.min.apply(null, chs.map(function(c) {
        return c.times.length;
    }));
    if (!npts) {
        return null;
    }

    var times = new Float64Array(npts);
    for (var i = 0; i < npts; i++) {
        times[i] = Number(chs[0].times[i]);
    }
    var increment = npts > 1 ? (times[npts - 1] - times[0]) / (npts - 1) : 0;

    var arrays = [
        { name: 'time', descr: '<f8', values: times },
        { name: 'start', descr: '<f8', values: new Float64Array([times[0]]) },
        { name: 'increment', descr: '<f8', values: new Float64Array([increment]) },
    ];
    var used = { time: true, start: true, increment: true };

    chs.forEach(function(ch) {
        var key = sanitizeExportName(ch.name, used);
        var values;
        if (ch.kind === 'digital') {
            values = new Uint8Array(npts);
            for (var sample = 0; sample < npts; sample++) {
                values[sample] = Math.round(ch.volts[sample]) ? 1 : 0;
            }
            arrays.push({ name: key, descr: '|u1', values: values });
        } else {
            values = new Float64Array(npts);
            for (var sampleIndex = 0; sampleIndex < npts; sampleIndex++) {
                values[sampleIndex] = Number(ch.volts[sampleIndex]);
            }
            arrays.push({ name: key, descr: '<f8', values: values });
        }
        used[key] = true;
    });

    return {
        arrays: arrays,
        increment: increment,
        npts: npts,
        start: times[0],
        times: times,
    };
}

function buildLittleEndianFloat64Bytes(values) {
    var out = new Uint8Array(values.length * 8);
    var view = new DataView(out.buffer);
    for (var i = 0; i < values.length; i++) {
        view.setFloat64(i * 8, Number(values[i]), true);
    }
    return out;
}

function buildNpyShapeString(length) {
    return '(' + length + ',)';
}

function buildNpyArrayBytes(arrayInfo) {
    var body;
    if (arrayInfo.descr === '<f8') {
        body = buildLittleEndianFloat64Bytes(arrayInfo.values);
    } else if (arrayInfo.descr === '|u1') {
        body = toU8(arrayInfo.values) || new Uint8Array(0);
    } else {
        throw new Error('Unsupported NPY descriptor: ' + arrayInfo.descr);
    }

    var header = (
        "{'descr': '" + arrayInfo.descr +
        "', 'fortran_order': False, 'shape': " + buildNpyShapeString(arrayInfo.values.length) +
        ", }"
    );
    var pad = 16 - ((10 + header.length + 1) % 16);
    if (pad === 16) {
        pad = 0;
    }
    header += Array(pad + 1).join(' ') + '\n';
    var headerBytes = encodeUtf8Text(header);

    var magic = new Uint8Array(10);
    magic[0] = 0x93;
    magic[1] = 0x4e;
    magic[2] = 0x55;
    magic[3] = 0x4d;
    magic[4] = 0x50;
    magic[5] = 0x59;
    magic[6] = 0x01;
    magic[7] = 0x00;
    var magicView = new DataView(magic.buffer);
    writeUint16LE(magicView, 8, headerBytes.length);

    return concatUint8Arrays([magic, headerBytes, body]);
}

function buildExportNPZArchive(entry) {
    var bundle = buildExportArrayBundle(entry);
    if (!bundle) {
        return null;
    }
    return buildStoredZipArchive(bundle.arrays.map(function(arrayInfo) {
        return {
            name: arrayInfo.name + '.npy',
            data: buildNpyArrayBytes(arrayInfo),
        };
    }));
}

function buildMatPaddedBytes(payload) {
    var pad = (8 - (payload.length % 8)) % 8;
    if (pad === 0) {
        return payload;
    }
    return concatUint8Arrays([payload, new Uint8Array(pad)]);
}

function buildMatElement(dataType, payload) {
    var header = new Uint8Array(8);
    var view = new DataView(header.buffer);
    writeUint32LE(view, 0, dataType);
    writeUint32LE(view, 4, payload.length);
    return concatUint8Arrays([header, buildMatPaddedBytes(payload)]);
}

function buildMatNumericMatrix(name, values) {
    var mxDOUBLE_CLASS = 6;
    var miINT8 = 1;
    var miINT32 = 5;
    var miUINT32 = 6;
    var miDOUBLE = 9;
    var miMATRIX = 14;

    var floatValues = values instanceof Float64Array ? values : Float64Array.from(values);

    var flags = new Uint8Array(8);
    var flagsView = new DataView(flags.buffer);
    writeUint32LE(flagsView, 0, mxDOUBLE_CLASS);
    writeUint32LE(flagsView, 4, 0);

    var dims = new Uint8Array(8);
    var dimsView = new DataView(dims.buffer);
    dimsView.setInt32(0, floatValues.length, true);
    dimsView.setInt32(4, 1, true);

    var matrixPayload = concatUint8Arrays([
        buildMatElement(miUINT32, flags),
        buildMatElement(miINT32, dims),
        buildMatElement(miINT8, encodeUtf8Text(name)),
        buildMatElement(miDOUBLE, buildLittleEndianFloat64Bytes(floatValues)),
    ]);

    return buildMatElement(miMATRIX, matrixPayload);
}

function buildExportMATPayload(entry) {
    var bundle = buildExportArrayBundle(entry);
    if (!bundle) {
        return null;
    }

    var header = new Uint8Array(128);
    var headerText = encodeUtf8Text('MATLAB 5.0 MAT-file, Platform: RigolWFM, Created by RigolWFM');
    header.set(headerText.slice(0, 116), 0);
    var headerView = new DataView(header.buffer);
    writeUint16LE(headerView, 124, 0x0100);
    header[126] = 0x49;
    header[127] = 0x4d;

    var matrices = [header];
    bundle.arrays.forEach(function(arrayInfo) {
        matrices.push(buildMatNumericMatrix(arrayInfo.name, arrayInfo.values));
    });
    return concatUint8Arrays(matrices);
}

function buildExportCSVText(entry) {
    var chs = getVisibleChannelsForEntry(entry);
    if (!chs.length) {
        return '';
    }
    var hScale = 1e-30;
    var hPrefix = '';
    var vScale = 1;
    var vPrefix = '';
    chs.forEach(function(ch) {
        var hs = bestScaleJS(ch.timeScale);
        if (hs[0] > hScale) {
            hScale = hs[0];
            hPrefix = hs[1];
        }
        if (ch.kind !== 'digital') {
            var vs = bestScaleJS(ch.voltPerDiv);
            if (vs[0] > vScale) {
                vScale = vs[0];
                vPrefix = vs[1];
            }
        }
    });
    var ch0 = chs[0];
    var npts = Math.min.apply(null, chs.map(function(c) {
        return c.times.length;
    }));
    var hUnitPrefix = hPrefix || ' ';
    var vUnitPrefix = vPrefix || ' ';
    var off = ch0.times[0] * hScale;
    var incr = npts > 1 ? ((ch0.times[npts - 1] - ch0.times[0]) / (npts - 1)) * hScale : 0;
    var rows = [];
    rows.push('X,' + chs.map(function(c) {
        return c.name;
    }).join(',') + ',Start,Increment');
    rows.push(
        hUnitPrefix + 's,' +
        chs.map(function(c) {
            return c.kind === 'digital' ? 'STATE' : (vUnitPrefix + (c.unit || 'V'));
        }).join(',') +
        ',' + formatExportFloat(off) +
        ',' + formatExportFloat(incr)
    );
    for (var i = 0; i < npts; i++) {
        var row = formatExportFloat(off + i * incr);
        chs.forEach(function(c) {
            if (c.kind === 'digital') {
                row += ',' + Math.round(c.volts[i]).toString();
            } else {
                row += ',' + (c.volts[i] * vScale).toFixed(2);
            }
        });
        rows.push(row);
    }
    return rows.join('\n');
}

function sigrokAnalogLabel(channel) {
    return channel.name + ' (V)';
}

function sigrokUnitsize(probeCount) {
    if (probeCount <= 8) {
        return 1;
    }
    if (probeCount <= 16) {
        return 2;
    }
    if (probeCount <= 32) {
        return 4;
    }
    return 8;
}

function formatSigrokSamplerate(sampleRate) {
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
        return '0 Hz';
    }
    var abs = Math.abs(sampleRate);
    var scale = 1;
    var prefix = '';
    if (abs >= 1e9) {
        scale = 1e-9;
        prefix = 'G';
    } else if (abs >= 1e6) {
        scale = 1e-6;
        prefix = 'M';
    } else if (abs >= 1e3) {
        scale = 1e-3;
        prefix = 'k';
    }
    return formatExportFloat(sampleRate * scale) + ' ' + prefix + 'Hz';
}

function buildSigrokAnalogPayload(channel, npts) {
    var data = new Uint8Array(npts * 4);
    var view = new DataView(data.buffer);
    for (var i = 0; i < npts; i++) {
        view.setFloat32(i * 4, channel.volts[i], true);
    }
    return data;
}

function buildSigrokLogicPayload(channels, npts) {
    var unitsize = sigrokUnitsize(channels.length);
    var data = new Uint8Array(npts * unitsize);
    for (var sample = 0; sample < npts; sample++) {
        var value = 0n;
        for (var bit = 0; bit < channels.length; bit++) {
            if (Math.round(channels[bit].volts[sample])) {
                value |= (1n << BigInt(bit));
            }
        }
        var offset = sample * unitsize;
        for (var byteIndex = 0; byteIndex < unitsize; byteIndex++) {
            data[offset + byteIndex] = Number((value >> BigInt(8 * byteIndex)) & 0xffn);
        }
    }
    return { unitsize: unitsize, data: data };
}

function buildExportSigrokMembers(entry) {
    var chs = getVisibleChannelsForEntry(entry);
    if (!chs.length) {
        return null;
    }
    var npts = Math.min.apply(null, chs.map(function(c) {
        return c.times.length;
    }));
    if (!npts) {
        return null;
    }

    var digitalChannels = chs.filter(function(c) {
        return c.kind === 'digital';
    });
    var analogChannels = chs.filter(function(c) {
        return c.kind !== 'digital';
    });

    var sampleRate = 0;
    var sampleTimes = chs[0].times;
    if (npts > 1) {
        var span = sampleTimes[npts - 1] - sampleTimes[0];
        if (span > 0) {
            sampleRate = (npts - 1) / span;
        }
    }

    var lines = ['[global]', 'sigrok version=0.5.2', '', '[device 1]'];
    if (digitalChannels.length) {
        lines.push('capturefile=logic-1');
        lines.push('total probes=' + digitalChannels.length);
    }
    lines.push('samplerate=' + formatSigrokSamplerate(sampleRate));
    lines.push('total analog=' + analogChannels.length);
    for (var probeIndex = 0; probeIndex < digitalChannels.length; probeIndex++) {
        lines.push('probe' + (probeIndex + 1) + '=' + digitalChannels[probeIndex].name);
    }
    for (var analogIndex = 0; analogIndex < analogChannels.length; analogIndex++) {
        var absoluteIndex = digitalChannels.length + analogIndex + 1;
        lines.push('analog' + absoluteIndex + '=' + sigrokAnalogLabel(analogChannels[analogIndex]));
    }
    if (digitalChannels.length) {
        lines.push('unitsize=' + sigrokUnitsize(digitalChannels.length));
    }
    lines.push('');

    var members = [
        { name: 'version', data: encodeUtf8Text('2') },
        { name: 'metadata', data: encodeUtf8Text(lines.join('\n')) },
    ];

    if (digitalChannels.length) {
        var logicPayload = buildSigrokLogicPayload(digitalChannels, npts);
        members.push({ name: 'logic-1-1', data: logicPayload.data });
    }
    for (var analogMemberIndex = 0; analogMemberIndex < analogChannels.length; analogMemberIndex++) {
        var channelNumber = digitalChannels.length + analogMemberIndex + 1;
        members.push({
            name: 'analog-1-' + channelNumber + '-1',
            data: buildSigrokAnalogPayload(analogChannels[analogMemberIndex], npts),
        });
    }

    return members;
}

function buildExportSigrokArchive(entry) {
    var members = buildExportSigrokMembers(entry);
    if (!members) {
        return null;
    }
    return buildStoredZipArchive(members);
}

function doExportCSV() {
    var active = getActiveEntry();
    var csvText = buildExportCSVText(active);
    if (!csvText) {
        return;
    }
    triggerDownload(csvText, currentFilename + '.csv', 'text/csv');
}

function pwlFloat(value) {
    // Seven significant digits, as Wfm.pwl() writes with "%.7g".
    if (!Number.isFinite(value)) {
        return String(value);
    }
    return Number.parseFloat(value.toPrecision(7)).toString();
}

function buildExportPWLText(entry) {
    // Mirrors Wfm.pwl(): a headerless, tab-separated table of time/voltage
    // pairs for one trace, shifted so the first sample sits at t=0.
    var chs = getVisibleChannelsForEntry(entry).filter(function(c) {
        return c.kind !== 'digital' && c.times && c.times.length;
    });
    if (!chs.length) {
        return '';
    }
    if (chs.length > 1) {
        return null;  // a PWL source drives one node
    }

    var ch = chs[0];
    var t0 = ch.times[0];
    var rows = [];
    for (var i = 0; i < ch.times.length; i++) {
        rows.push(pwlFloat(ch.times[i] - t0) + '\t' + pwlFloat(ch.volts[i]));
    }
    return rows.join('\n') + '\n';
}

function doExportPWL() {
    var active = getActiveEntry();
    var pwlText = buildExportPWLText(active);
    if (pwlText === null) {
        showError('PWL holds one waveform; hide the other channels and export again.');
        return;
    }
    if (!pwlText) {
        return;
    }
    triggerDownload(pwlText, currentFilename + '.pwl', 'text/plain');
}

function doExportNPZ() {
    var active = getActiveEntry();
    var archive = buildExportNPZArchive(active);
    if (!archive) {
        return;
    }
    triggerDownload(archive, currentFilename + '.npz', 'application/zip');
}

function doExportMAT() {
    var active = getActiveEntry();
    var payload = buildExportMATPayload(active);
    if (!payload) {
        return;
    }
    triggerDownload(payload, currentFilename + '.mat', 'application/octet-stream');
}

function doExportInfo() {
    var active = getActiveEntry();
    if (!active) {
        return;
    }
    triggerDownload(buildInfoText(active.result, active.filename), currentFilename + '.txt', 'text/plain;charset=utf-8');
}

function doExportSigrok() {
    var active = getActiveEntry();
    var archive = buildExportSigrokArchive(active);
    if (!archive) {
        return;
    }
    triggerDownload(archive, currentFilename + '.sr', 'application/zip');
}

function doExportWAV() {
    var active = getActiveEntry();
    var chs = getVisibleChannelsForEntry(active);
    if (!chs.length) {
        return;
    }
    var nch = chs.length;
    var npts = Math.min.apply(null, chs.map(function(c) {
        return c.times.length;
    }));
    if (!npts) {
        return;
    }
    var ch0 = chs[0];
    var spp = npts > 1 ? (ch0.times[npts - 1] - ch0.times[0]) / (npts - 1) : 1e-6;
    var maxU32 = 4294967295;
    var sampleRate = Math.min(Math.max(Math.round(1 / spp), 1), Math.floor(maxU32 / Math.max(nch, 1)));
    var scaled = chs.map(function(ch) {
        var vMin = Infinity;
        var vMax = -Infinity;
        for (var i = 0; i < npts; i++) {
            if (ch.volts[i] < vMin) {
                vMin = ch.volts[i];
            }
            if (ch.volts[i] > vMax) {
                vMax = ch.volts[i];
            }
        }
        var out = new Uint8Array(npts);
        if (vMax === vMin) {
            out.fill(128);  // unsigned 8-bit PCM silence
            return out;
        }
        var range = Math.max(vMax - vMin, 1e-30);
        var sc = 250 * 0.95 / range;
        for (var j = 0; j < npts; j++) {
            out[j] = Math.max(0, Math.min(255, Math.round((ch.volts[j] - vMin) * sc)));
        }
        return out;
    });
    var pcm = new Uint8Array(npts * nch);
    for (var ci = 0; ci < nch; ci++) {
        for (var k = 0; k < npts; k++) {
            pcm[k * nch + ci] = scaled[ci][k];
        }
    }
    var buf = new ArrayBuffer(44 + pcm.length);
    var dv = new DataView(buf);

    function wStr(off, s) {
        for (var i = 0; i < s.length; i++) {
            dv.setUint8(off + i, s.charCodeAt(i));
        }
    }

    wStr(0, 'RIFF');
    dv.setUint32(4, 36 + pcm.length, true);
    wStr(8, 'WAVE');
    wStr(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, nch, true);
    dv.setUint32(24, sampleRate, true);
    dv.setUint32(28, sampleRate * nch, true);
    dv.setUint16(32, nch, true);
    dv.setUint16(34, 8, true);
    wStr(36, 'data');
    dv.setUint32(40, pcm.length, true);
    new Uint8Array(buf, 44).set(pcm);
    triggerDownload(buf, currentFilename + '.wav', 'audio/wav');
}

function doExportPNG() {
    var chs = getVisibleChannels();
    if (!chs.length) {
        return;
    }
    var cv = document.getElementById('scope');
    var url = cv.toDataURL('image/png');
    var a = document.createElement('a');
    a.href = url;
    a.download = currentFilename + '.png';
    a.click();
}

function doExportSVG() {
    var active = getActiveEntry();
    var chs = getVisibleChannels();
    if (!chs.length || !active) {
        return;
    }
    var svgStr = renderToSVG({
        format: active.result.format,
        formatLabel: currentFormatLabel(),
        bounds: currentGraphBounds,
        channels: chs,
    });
    triggerDownload(svgStr, currentFilename + '.svg', 'image/svg+xml');
}

var loadedFiles = [];
var activeFileId = null;
var nextFileId = 1;
var nextTraceColorIndex = 0;
var graphAxisModes = { t: 'auto', v: 'auto' };
var graphManualBounds = {
    tMin: NaN,
    tMax: NaN,
    vMin: NaN,
    vMax: NaN,
};
var currentGraphBounds = null;
var currentFilename = 'waveform';
var currentSourceFilename = 'waveform.wfm';
var zoomSelection = null;
var showLegend = false;
var showFineGrid = true;
var lightMode = false;

function resetGraphAxisState() {
    graphAxisModes.t = 'auto';
    graphAxisModes.v = 'auto';
    graphManualBounds.tMin = NaN;
    graphManualBounds.tMax = NaN;
    graphManualBounds.vMin = NaN;
    graphManualBounds.vMax = NaN;
}

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function stemForFilename(filename) {
    return filename.replace(/\.[^.]+$/, '') || filename;
}

function traceAppearanceForIndex(index) {
    var paletteLength = TRACE_BASE_PALETTE.length;
    var styleIndex = Math.floor(index / paletteLength);
    var colorIndex = index % paletteLength;
    var style = TRACE_STYLE_CYCLE[styleIndex % TRACE_STYLE_CYCLE.length];
    var color = styleIndex < TRACE_STYLE_CYCLE.length ?
        TRACE_BASE_PALETTE[colorIndex] :
        hslToHex((index - paletteLength * TRACE_STYLE_CYCLE.length) * 137.508, 82, 60);

    return {
        color: color,
        lineStyle: style.id,
        lineDash: style.dash.slice(),
        lineCap: style.cap,
    };
}

function allocateTraceAppearance() {
    return traceAppearanceForIndex(nextTraceColorIndex++);
}

function traceDashArray(channel) {
    if (Array.isArray(channel && channel.lineDash)) {
        return channel.lineDash;
    }
    return [];
}

function traceLineCap(channel) {
    return channel && channel.lineCap ? channel.lineCap : 'round';
}

function traceSvgDash(channel) {
    var dash = traceDashArray(channel);
    return dash.length ? dash.join(' ') : '';
}

function channelPlotVertices(channel, xOf, yOf, maxPts) {
    var count = channel.times.length;
    var points = [];
    if (!count) {
        return points;
    }

    if (channel.kind === 'digital') {
        var level = channel.volts[0];
        points.push([xOf(channel.times[0]), yOf(level)]);
        for (var i = 1; i < count; i++) {
            if (channel.volts[i] !== level) {
                var x = xOf(channel.times[i]);
                points.push([x, yOf(level)]);
                level = channel.volts[i];
                points.push([x, yOf(level)]);
            }
        }
        if (count > 1) {
            points.push([xOf(channel.times[count - 1]), yOf(level)]);
        }
        return points;
    }

    var skip = Math.max(1, Math.floor(count / maxPts));
    for (var index = 0; index < count; index += skip) {
        points.push([xOf(channel.times[index]), yOf(channel.volts[index])]);
    }
    if (count > 1) {
        var lastPoint = points[points.length - 1];
        var lastX = xOf(channel.times[count - 1]);
        var lastY = yOf(channel.volts[count - 1]);
        if (!lastPoint || lastPoint[0] !== lastX || lastPoint[1] !== lastY) {
            points.push([lastX, lastY]);
        }
    }
    return points;
}

function normalizeColor(color, fallback) {
    return /^#[0-9a-f]{6}$/i.test(color || '') ? String(color).toLowerCase() : fallback;
}

function plural(word, count) {
    return count === 1 ? word : word + 's';
}

function triggerSummaryText(triggerInfo) {
    if (!triggerInfo) {
        return '';
    }
    var parts = [];
    if (triggerInfo.source) {
        parts.push(triggerInfo.source);
    }
    if (typeof triggerInfo.level === 'number') {
        parts.push(compactEngineeringValue(triggerInfo.level, 'V'));
    }
    return parts.join(' ');
}

function triggerSummary(entry) {
    var info = entry.result.triggerInfo;
    var unknownLabel = /\.wfm$/i.test(entry.filename) ? 'Unknown' : 'Not available';
    if (!info) {
        return unknownLabel;
    }
    if (info.mode === 'alt') {
        var altParts = [];
        if (info.trigger1) {
            altParts.push(triggerSummaryText(info.trigger1) || 'Unknown');
        }
        if (info.trigger2) {
            altParts.push(triggerSummaryText(info.trigger2) || 'Unknown');
        }
        return altParts.join(' | ') || unknownLabel;
    }
    return triggerSummaryText(info) || unknownLabel;
}

function findLoadedFile(fileId) {
    for (var i = 0; i < loadedFiles.length; i++) {
        if (loadedFiles[i].id === fileId) {
            return loadedFiles[i];
        }
    }
    return null;
}

function getActiveEntry() {
    if (!loadedFiles.length) {
        return null;
    }
    for (var i = 0; i < loadedFiles.length; i++) {
        if (loadedFiles[i].id === activeFileId) {
            return loadedFiles[i];
        }
    }
    return loadedFiles[0];
}

function syncCurrentFileContext() {
    var active = getActiveEntry();
    if (!active) {
        currentFilename = 'waveform';
        currentSourceFilename = 'waveform.wfm';
        return;
    }
    activeFileId = active.id;
    currentFilename = active.stem;
    currentSourceFilename = active.filename;
}

function channelSeriesName(entry, ch) {
    if (loadedFiles.length === 1) {
        return ch.name;
    }
    return ch.name + ' \u00b7 ' + entry.filename;
}

function getVisibleChannelsForEntry(entry) {
    if (!entry) {
        return [];
    }
    return entry.result.channels.filter(function(_, idx) {
        return entry.channelEnabled[idx];
    }).map(function(ch) {
        return Object.assign({}, ch);
    });
}

function getVisibleChannels() {
    var visible = [];
    loadedFiles.forEach(function(entry) {
        getVisibleChannelsForEntry(entry).forEach(function(ch) {
            var legendLabel = entry.stem + ' ' + ch.name;
            var seriesName = channelSeriesName(entry, ch);
            ch.name = seriesName;
            ch.displayName = seriesName;
            ch.legendLabel = legendLabel;
            visible.push(ch);
        });
    });
    return visible;
}

function currentFormatLabel() {
    if (!loadedFiles.length) {
        return '';
    }
    if (loadedFiles.length === 1) {
        var active = getActiveEntry();
        return active ? active.result.format : '';
    }
    return loadedFiles.length + ' ' + plural('file', loadedFiles.length);
}

function clearCanvas() {
    var cv = document.getElementById('scope');
    var width = cv.offsetWidth || cv.width || 800;
    var height = cv.offsetHeight || cv.height || 480;
    cv.width = width;
    cv.height = height;
    var ctx = cv.getContext('2d');
    ctx.fillStyle = currentPlotTheme().background;
    ctx.fillRect(0, 0, width, height);
}

function updateStatus() {
}

function renderFileList() {
    if (!loadedFiles.length) {
        fileList.innerHTML = '';
        return;
    }

    fileList.innerHTML = loadedFiles.map(function(entry) {
        return '<div class="file-card" data-file-id="' + entry.id + '">' +
            '<div class="file-card-header">' +
            '<div class="file-card-name" data-file-id="' + entry.id + '">' + escapeHtml(entry.filename) + '</div>' +
            '<button type="button" class="file-card-close" data-file-id="' + entry.id + '" aria-label="Remove ' + escapeHtml(entry.filename) + '">&times;</button>' +
            '</div>' +
            '<div class="file-card-body" data-file-id="' + entry.id + '">' +
            '<div class="file-card-line"><span class="file-card-label">Format</span><span class="file-card-value">' + escapeHtml(entry.result.format) + '</span></div>' +
            '<div class="file-card-channels">' +
            entry.result.channels.map(function(ch, idx) {
                var toggleId = 'file-channel-' + entry.id + '-' + idx;
                var colorValue = normalizeColor(ch.color, '#ffffff');
                return '<div class="file-channel' + (entry.channelEnabled[idx] ? '' : ' ch-off') + '" data-file-id="' + entry.id + '" data-channel-index="' + idx + '">' +
                    '<input type="checkbox" class="file-channel-toggle" id="' + toggleId + '" data-file-id="' + entry.id + '" data-channel-index="' + idx + '"' + (entry.channelEnabled[idx] ? ' checked' : '') + '>' +
                    '<input type="color" class="file-color-input" data-file-id="' + entry.id + '" data-channel-index="' + idx + '" value="' + colorValue + '" aria-label="Choose color for ' + escapeHtml(ch.name) + '" title="Choose color for ' + escapeHtml(ch.name) + '">' +
                    '<label class="file-channel-chip" for="' + toggleId + '" data-file-id="' + entry.id + '" data-channel-index="' + idx + '">' + escapeHtml(ch.name) + '</label>' +
                    '</div>';
            }).join('') +
            '</div>' +
            '</div>' +
            '</div>';
    }).join('');
}

function refreshView(extraMessage) {
    hideChannelTooltip();
    cancelZoomSelection();
    syncCurrentFileContext();
    renderFileList();
    filesPanel.classList.toggle('visible', loadedFiles.length > 0);
    exportBtn.disabled = !loadedFiles.length;
    updateStatus(extraMessage);

    if (!loadedFiles.length) {
        resetGraphAxisState();
        currentGraphBounds = null;
        dropZone.classList.remove('hidden');
        scopeCanvas.classList.remove('visible');
        hideError();
        syncAxisInputs(null, false);
        clearCanvas();
        return;
    }

    dropZone.classList.add('hidden');
    scopeCanvas.classList.add('visible');

    var visible = getVisibleChannels();
    if (!visible.length) {
        currentGraphBounds = null;
        hideError();
        syncAxisInputs(null, false);
        clearCanvas();
        return;
    }

    hideError();
    currentGraphBounds = resolveGraphBounds(visible);
    syncAxisInputs(currentGraphBounds, true);
    render({
        format: currentSourceFilename,
        formatLabel: currentFormatLabel(),
        bounds: currentGraphBounds,
        channels: visible,
    });
}

function setActiveFile(fileId) {
    if (activeFileId === fileId) {
        return;
    }
    activeFileId = fileId;
    syncCurrentFileContext();
}

function removeLoadedFile(fileId) {
    var index = -1;
    for (var i = 0; i < loadedFiles.length; i++) {
        if (loadedFiles[i].id === fileId) {
            index = i;
            break;
        }
    }
    if (index < 0) {
        return;
    }

    loadedFiles.splice(index, 1);
    if (!loadedFiles.length) {
        nextTraceColorIndex = 0;
    }
    if (activeFileId === fileId) {
        if (loadedFiles[index]) {
            activeFileId = loadedFiles[index].id;
        } else if (loadedFiles[index - 1]) {
            activeFileId = loadedFiles[index - 1].id;
        } else {
            activeFileId = null;
        }
    }
    refreshView();
}

var dropZone = document.getElementById('drop-zone');
var scopeCanvas = document.getElementById('scope');
var zoomRect = document.getElementById('zoom-rect');
var errorBox = document.getElementById('error-box');
var errorBoxClose = document.getElementById('error-box-close');
var errorBoxMessage = document.getElementById('error-box-message');
var mainContainer = document.getElementById('main-container');
var displayArea = document.getElementById('display-area');
var axisTminInput = document.getElementById('axis-tmin');
var axisTmaxInput = document.getElementById('axis-tmax');
var axisVminInput = document.getElementById('axis-vmin');
var axisVmaxInput = document.getElementById('axis-vmax');
var showLegendToggle = document.getElementById('show-legend-toggle');
var showFineGridToggle = document.getElementById('show-fine-grid-toggle');
var lightModeToggle = document.getElementById('light-mode-toggle');
var axisResetBtn = document.getElementById('axis-reset-btn');
var filesPanel = document.getElementById('files-panel');
var fileList = document.getElementById('file-list');
var dragOverlay = document.getElementById('drag-overlay');
var channelTooltip = document.getElementById('channel-tooltip');
var channelTooltipText = document.getElementById('channel-tooltip-text');
var exportModal = document.getElementById('export-modal');
var exportBtn = document.getElementById('export-btn');
var dragDepth = 0;
showLegend = showLegendToggle.checked;
showFineGrid = showFineGridToggle.checked;
lightMode = lightModeToggle.checked;
document.body.classList.toggle('light-mode', lightMode);

function hideChannelTooltip() {
    channelTooltip.classList.remove('visible');
    channelTooltip.classList.remove('file-tooltip');
    channelTooltip.style.left = '';
    channelTooltip.style.top = '';
    channelTooltip.style.visibility = '';
}

function showSidebarTooltip(text, anchorEl, isFileTooltip) {
    if (!text || !anchorEl) {
        hideChannelTooltip();
        return;
    }

    channelTooltipText.textContent = text;
    channelTooltip.classList.toggle('file-tooltip', Boolean(isFileTooltip));
    channelTooltip.classList.add('visible');
    channelTooltip.style.visibility = 'hidden';

    var tooltipRect = channelTooltip.getBoundingClientRect();
    var graphRect = displayArea.getBoundingClientRect();
    var containerRect = mainContainer.getBoundingClientRect();
    var anchorRect = anchorEl.getBoundingClientRect();
    var minLeft = containerRect.left + 12;
    var maxLeft = Math.max(minLeft, containerRect.right - tooltipRect.width - 12);
    var minTop = Math.max(containerRect.top + 12, 12);
    var maxTop = Math.max(minTop, Math.min(containerRect.bottom - tooltipRect.height - 12, window.innerHeight - tooltipRect.height - 12));
    var preferredLeft = graphRect.left + (isFileTooltip ? 18 : -2);
    var left = Math.max(minLeft, Math.min(preferredLeft, maxLeft));
    var top = Math.min(Math.max(anchorRect.top - 8, minTop), maxTop);

    channelTooltip.style.left = Math.round(left) + 'px';
    channelTooltip.style.top = Math.round(top) + 'px';
    channelTooltip.style.visibility = 'visible';
}

function showChannelTooltip(fileId, channelIndex, anchorEl) {
    var entry = findLoadedFile(fileId);
    if (!entry || !entry.result.channels[channelIndex]) {
        hideChannelTooltip();
        return;
    }

    var channelBounds = entry.channelEnabled[channelIndex] ? currentGraphBounds : null;
    showSidebarTooltip(
        channelInfoText(entry.result.channels[channelIndex], summarizeChannelVoltages(entry.result.channels[channelIndex], channelBounds)),
        anchorEl,
        false
    );
}

function showFileInfoTooltip(fileId, anchorEl) {
    var entry = findLoadedFile(fileId);
    if (!entry) {
        hideChannelTooltip();
        return;
    }

    showSidebarTooltip(buildInfoHeaderText(entry.result, entry.filename, false).replace(/\s+$/, ''), anchorEl, true);
}

function clearDragState() {
    dragDepth = 0;
    dragOverlay.classList.remove('active');
    dropZone.classList.remove('drag-over');
}

function getPlotPixelRect() {
    var canvasRect = scopeCanvas.getBoundingClientRect();
    var width = canvasRect.width || scopeCanvas.clientWidth || scopeCanvas.width || 0;
    var height = canvasRect.height || scopeCanvas.clientHeight || scopeCanvas.height || 0;
    return {
        left: M.l,
        top: M.t,
        right: Math.max(M.l, width - M.r),
        bottom: Math.max(M.t, height - M.b),
    };
}

function canvasPointFromEvent(e) {
    var canvasRect = scopeCanvas.getBoundingClientRect();
    return {
        x: e.clientX - canvasRect.left,
        y: e.clientY - canvasRect.top,
    };
}

function pointInPlot(point, plotRect) {
    return point.x >= plotRect.left &&
        point.x <= plotRect.right &&
        point.y >= plotRect.top &&
        point.y <= plotRect.bottom;
}

function clampPointToPlot(point, plotRect) {
    return {
        x: Math.min(Math.max(point.x, plotRect.left), plotRect.right),
        y: Math.min(Math.max(point.y, plotRect.top), plotRect.bottom),
    };
}

function hideZoomRect() {
    zoomRect.classList.remove('visible');
    zoomRect.style.left = '';
    zoomRect.style.top = '';
    zoomRect.style.width = '';
    zoomRect.style.height = '';
}

function cancelZoomSelection() {
    zoomSelection = null;
    hideZoomRect();
}

function updateZoomRect() {
    if (!zoomSelection) {
        hideZoomRect();
        return;
    }

    var left = Math.min(zoomSelection.start.x, zoomSelection.current.x);
    var right = Math.max(zoomSelection.start.x, zoomSelection.current.x);
    var top = Math.min(zoomSelection.start.y, zoomSelection.current.y);
    var bottom = Math.max(zoomSelection.start.y, zoomSelection.current.y);

    zoomRect.style.left = Math.round(left) + 'px';
    zoomRect.style.top = Math.round(top) + 'px';
    zoomRect.style.width = Math.max(1, Math.round(right - left)) + 'px';
    zoomRect.style.height = Math.max(1, Math.round(bottom - top)) + 'px';
    zoomRect.classList.add('visible');
}

function selectionBoundsFromZoom(selection) {
    var plotWidth = selection.plotRect.right - selection.plotRect.left;
    var plotHeight = selection.plotRect.bottom - selection.plotRect.top;
    var x1 = Math.min(selection.start.x, selection.current.x);
    var x2 = Math.max(selection.start.x, selection.current.x);
    var y1 = Math.min(selection.start.y, selection.current.y);
    var y2 = Math.max(selection.start.y, selection.current.y);
    var bounds = selection.bounds;

    function tOf(x) {
        return bounds.tMin + (x - selection.plotRect.left) / plotWidth * (bounds.tMax - bounds.tMin);
    }

    function vOf(y) {
        return bounds.vMax - (y - selection.plotRect.top) / plotHeight * (bounds.vMax - bounds.vMin);
    }

    return {
        tMin: tOf(x1),
        tMax: tOf(x2),
        vMin: vOf(y2),
        vMax: vOf(y1),
    };
}

function beginZoomSelection(e) {
    if (e.button !== 0 || !currentGraphBounds || !scopeCanvas.classList.contains('visible')) {
        return;
    }

    var plotRect = getPlotPixelRect();
    var point = canvasPointFromEvent(e);
    if (!pointInPlot(point, plotRect)) {
        return;
    }

    hideChannelTooltip();
    zoomSelection = {
        bounds: currentGraphBounds,
        plotRect: plotRect,
        start: clampPointToPlot(point, plotRect),
        current: clampPointToPlot(point, plotRect),
    };
    updateZoomRect();
    e.preventDefault();
}

function updateZoomSelection(e) {
    if (!zoomSelection) {
        return;
    }

    zoomSelection.current = clampPointToPlot(canvasPointFromEvent(e), zoomSelection.plotRect);
    updateZoomRect();
    e.preventDefault();
}

function finishZoomSelection(e) {
    if (!zoomSelection) {
        return;
    }

    if (e) {
        zoomSelection.current = clampPointToPlot(canvasPointFromEvent(e), zoomSelection.plotRect);
    }

    var selection = zoomSelection;
    var width = Math.abs(selection.current.x - selection.start.x);
    var height = Math.abs(selection.current.y - selection.start.y);
    cancelZoomSelection();

    if (width < 6 || height < 6) {
        return;
    }

    var zoomBounds = selectionBoundsFromZoom(selection);
    if (!graphBoundsAreUsable(zoomBounds)) {
        return;
    }

    graphAxisModes.t = 'manual';
    graphAxisModes.v = 'manual';
    graphManualBounds.tMin = zoomBounds.tMin;
    graphManualBounds.tMax = zoomBounds.tMax;
    graphManualBounds.vMin = zoomBounds.vMin;
    graphManualBounds.vMax = zoomBounds.vMax;
    refreshView();
}

function hideError() {
    errorBox.classList.remove('visible');
    errorBox.setAttribute('aria-hidden', 'true');
}

function applyAxisInputs() {
    if (!currentGraphBounds) {
        return;
    }

    var bounds = {
        tMin: parseAxisInputValue(axisTminInput.value, 's'),
        tMax: parseAxisInputValue(axisTmaxInput.value, 's'),
        vMin: parseAxisInputValue(axisVminInput.value, 'V'),
        vMax: parseAxisInputValue(axisVmaxInput.value, 'V'),
    };

    if (!graphBoundsAreUsable(bounds)) {
        return;
    }

    if (graphAxisModes.t === 'manual' || !axisRangesMatch(bounds.tMin, bounds.tMax, currentGraphBounds.tMin, currentGraphBounds.tMax)) {
        graphAxisModes.t = 'manual';
        graphManualBounds.tMin = bounds.tMin;
        graphManualBounds.tMax = bounds.tMax;
    }

    if (graphAxisModes.v === 'manual' || !axisRangesMatch(bounds.vMin, bounds.vMax, currentGraphBounds.vMin, currentGraphBounds.vMax)) {
        graphAxisModes.v = 'manual';
        graphManualBounds.vMin = bounds.vMin;
        graphManualBounds.vMax = bounds.vMax;
    }

    refreshView();
}

function resetAxisView() {
    resetGraphAxisState();
    refreshView();
}

function openFilePicker() {
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.wfm,.bin,.trc,.isf,.hdr,.wvf';
    inp.multiple = true;
    inp.onchange = function(e) {
        loadFiles(e.target.files);
    };
    inp.click();
}

document.getElementById('open-btn').addEventListener('click', openFilePicker);
dropZone.addEventListener('click', openFilePicker);
dropZone.addEventListener('dragover', function(e) {
    e.preventDefault();
    dropZone.classList.add('drag-over');
});
dropZone.addEventListener('dragleave', function() {
    dropZone.classList.remove('drag-over');
});
dropZone.addEventListener('drop', function(e) {
    e.preventDefault();
    e.stopPropagation();
    clearDragState();
    loadFiles(e.dataTransfer.files);
});

document.addEventListener('dragenter', function(e) {
    if (e.dataTransfer && e.dataTransfer.types && Array.from(e.dataTransfer.types).indexOf('Files') >= 0) {
        dragDepth++;
        dragOverlay.classList.add('active');
    }
});
document.addEventListener('dragleave', function() {
    if (--dragDepth <= 0) {
        dragDepth = 0;
        dragOverlay.classList.remove('active');
    }
});
document.addEventListener('dragover', function(e) {
    e.preventDefault();
});
document.addEventListener('drop', function(e) {
    e.preventDefault();
    clearDragState();
    loadFiles(e.dataTransfer.files);
});
document.addEventListener('scroll', hideChannelTooltip, true);
document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') {
        cancelZoomSelection();
        hideError();
    }
});
window.addEventListener('blur', cancelZoomSelection);
scopeCanvas.addEventListener('mousedown', beginZoomSelection);
window.addEventListener('mousemove', updateZoomSelection);
window.addEventListener('mouseup', finishZoomSelection);

exportBtn.addEventListener('click', function() {
    exportModal.classList.add('open');
});
errorBoxClose.addEventListener('click', hideError);
document.getElementById('export-modal-close').addEventListener('click', function() {
    exportModal.classList.remove('open');
});
exportModal.addEventListener('click', function(e) {
    if (e.target === exportModal) {
        exportModal.classList.remove('open');
    }
});

document.getElementById('exp-csv').addEventListener('click', function() {
    doExportCSV();
    exportModal.classList.remove('open');
});
document.getElementById('exp-pwl').addEventListener('click', function() {
    doExportPWL();
    exportModal.classList.remove('open');
});
document.getElementById('exp-npz').addEventListener('click', function() {
    doExportNPZ();
    exportModal.classList.remove('open');
});
document.getElementById('exp-mat').addEventListener('click', function() {
    doExportMAT();
    exportModal.classList.remove('open');
});
document.getElementById('exp-info').addEventListener('click', function() {
    doExportInfo();
    exportModal.classList.remove('open');
});
document.getElementById('exp-sigrok').addEventListener('click', function() {
    doExportSigrok();
    exportModal.classList.remove('open');
});
document.getElementById('exp-wav').addEventListener('click', function() {
    doExportWAV();
    exportModal.classList.remove('open');
});
document.getElementById('exp-png').addEventListener('click', function() {
    doExportPNG();
    exportModal.classList.remove('open');
});
document.getElementById('exp-svg').addEventListener('click', function() {
    doExportSVG();
    exportModal.classList.remove('open');
});

[axisTminInput, axisTmaxInput, axisVminInput, axisVmaxInput].forEach(function(input) {
    input.addEventListener('change', applyAxisInputs);
    input.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            applyAxisInputs();
        }
    });
});
axisResetBtn.addEventListener('click', resetAxisView);
showLegendToggle.addEventListener('change', function() {
    showLegend = showLegendToggle.checked;
    if (loadedFiles.length) {
        refreshView();
    }
});
showFineGridToggle.addEventListener('change', function() {
    showFineGrid = showFineGridToggle.checked;
    if (loadedFiles.length) {
        refreshView();
    }
});
lightModeToggle.addEventListener('change', function() {
    lightMode = lightModeToggle.checked;
    document.body.classList.toggle('light-mode', lightMode);
    refreshView();
});

fileList.addEventListener('click', function(e) {
    var closeBtn = e.target.closest('.file-card-close');
    if (closeBtn) {
        removeLoadedFile(Number(closeBtn.dataset.fileId));
        return;
    }

    var channelControl = e.target.closest('.file-channel');
    if (channelControl) {
        return;
    }

    var card = e.target.closest('.file-card');
    if (card) {
        setActiveFile(Number(card.dataset.fileId));
    }
});

fileList.addEventListener('mouseover', function(e) {
    var nameEl = e.target.closest('.file-card-name');
    if (nameEl) {
        showFileInfoTooltip(Number(nameEl.dataset.fileId), nameEl);
        return;
    }

    var chip = e.target.closest('.file-channel-chip');
    if (chip) {
        showChannelTooltip(Number(chip.dataset.fileId), Number(chip.dataset.channelIndex), chip);
    }
});

fileList.addEventListener('mouseout', function(e) {
    if (e.target.closest('.file-card-name') || e.target.closest('.file-channel-chip')) {
        hideChannelTooltip();
    }
});

fileList.addEventListener('mouseleave', hideChannelTooltip);

fileList.addEventListener('change', function(e) {
    if (e.target.classList.contains('file-channel-toggle')) {
        var fileId = Number(e.target.dataset.fileId);
        var channelIndex = Number(e.target.dataset.channelIndex);
        setActiveFile(fileId);
        for (var i = 0; i < loadedFiles.length; i++) {
            if (loadedFiles[i].id === fileId) {
                loadedFiles[i].channelEnabled[channelIndex] = e.target.checked;
                break;
            }
        }
        refreshView();
        return;
    }

    if (e.target.classList.contains('file-color-input')) {
        setActiveFile(Number(e.target.dataset.fileId));
        updateChannelColor(Number(e.target.dataset.fileId), Number(e.target.dataset.channelIndex), e.target.value);
    }
});

fileList.addEventListener('input', function(e) {
    if (e.target.classList.contains('file-color-input')) {
        setActiveFile(Number(e.target.dataset.fileId));
        updateChannelColor(Number(e.target.dataset.fileId), Number(e.target.dataset.channelIndex), e.target.value);
    }
});

// ---------------------------------------------------------------------------
// Yokogawa .hdr + .wvf two-file format
// ---------------------------------------------------------------------------

function shouldSkipYokogawaWvf(file, fileMap) {
    var name = lowerFilename(file && file.name);
    if (!/\.wvf$/i.test(name)) {
        return false;
    }
    var hdrName = name.replace(/\.wvf$/i, '.hdr');
    return Object.prototype.hasOwnProperty.call(fileMap, hdrName);
}

function looksLikeYokogawaHdr(buffer, filename) {
    if (!/\.hdr$/i.test(filename || '')) {
        return false;
    }
    var headBytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512));
    var head = decodeUtf8Bytes(headBytes);
    return head.indexOf('$PublicInfo') >= 0;
}

function yokogawaHdrSplitSections(text) {
    var lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    var publicInfo = {};
    var groups = [];
    var current = null;

    for (var li = 0; li < lines.length; li++) {
        var line = lines[li];
        var stripped = line.trim();
        if (!stripped) { continue; }

        if (stripped === '$PublicInfo') {
            current = publicInfo;
        } else if (/^\$Group\d+$/.test(stripped)) {
            current = {};
            groups.push(current);
        } else if (stripped.charAt(0) === '$') {
            current = null;
        } else if (current !== null) {
            var spIdx = stripped.search(/\s/);
            var key = spIdx < 0 ? stripped : stripped.substring(0, spIdx);
            var val = spIdx < 0 ? '' : stripped.substring(spIdx + 1).trim();
            if (!Object.prototype.hasOwnProperty.call(current, key)) {
                current[key] = { line: line, val: val };
            }
        }
    }
    return { publicInfo: publicInfo, groups: groups };
}

function yokogawaHdrReq(sec, key) {
    if (!Object.prototype.hasOwnProperty.call(sec, key)) {
        throw new Error('Yokogawa .hdr missing required field: ' + key);
    }
    return sec[key].val;
}

function yokogawaHdrOpt(sec, key) {
    return Object.prototype.hasOwnProperty.call(sec, key) ? sec[key].val : null;
}

function yokogawaHdrOptLine(sec, key) {
    return Object.prototype.hasOwnProperty.call(sec, key) ? sec[key].line : null;
}

function yokogawaVdtypeColPositions(vdtypeLine) {
    var positions = [];
    var re = /[IFBifb]\w*/g;
    var m;
    while ((m = re.exec(vdtypeLine)) !== null) {
        positions.push(m.index);
    }
    return positions;
}

function yokogawaColAlignedValues(line, colPositions, nTraces) {
    var result = [];
    var tokenMap = {};
    if (line) {
        var re = /\S+/g;
        var m;
        while ((m = re.exec(line)) !== null) {
            tokenMap[m.index] = m[0];
        }
    }
    for (var ti = 0; ti < nTraces; ti++) {
        var col = ti < colPositions.length ? colPositions[ti] : -1;
        result.push(col >= 0 && Object.prototype.hasOwnProperty.call(tokenMap, col) ? tokenMap[col] : null);
    }
    return result;
}

function yokogawaParseHdrText(text) {
    var sections = yokogawaHdrSplitSections(text);
    var pub = sections.publicInfo;
    var grpRaws = sections.groups;

    var info = {
        model:             yokogawaHdrReq(pub, 'Model'),
        endian:            yokogawaHdrReq(pub, 'Endian'),
        dataFormat:        yokogawaHdrReq(pub, 'DataFormat'),
        dataOffset:        parseInt(yokogawaHdrReq(pub, 'DataOffset'), 10) || 0,
        groups:            [],
    };

    for (var gi = 0; gi < grpRaws.length; gi++) {
        var gd = grpRaws[gi];
        var nTraces = parseInt(yokogawaHdrReq(gd, 'TraceNumber'), 10);
        var nBlocks = parseInt(yokogawaHdrReq(gd, 'BlockNumber'), 10);

        var traceNames   = yokogawaHdrReq(gd, 'TraceName').split(/\s+/);
        var blockSizes   = yokogawaHdrReq(gd, 'BlockSize').split(/\s+/).map(Number);
        var vResolutions = yokogawaHdrReq(gd, 'VResolution').split(/\s+/).map(parseFloat);
        var vOffsets     = yokogawaHdrReq(gd, 'VOffset').split(/\s+/).map(parseFloat);
        var hResolutions = yokogawaHdrReq(gd, 'HResolution').split(/\s+/).map(parseFloat);
        var hOffsets     = yokogawaHdrReq(gd, 'HOffset').split(/\s+/).map(parseFloat);

        // VDataType: parse codes and record column positions for alignment
        var vdtypeEntry = gd['VDataType'];
        if (!vdtypeEntry) {
            throw new Error('Yokogawa .hdr Group' + (gi + 1) + ' missing VDataType');
        }
        var vdtypeLine = vdtypeEntry.line;
        var colPos = yokogawaVdtypeColPositions(vdtypeLine);
        var vdtypeToks = vdtypeEntry.val.split(/\s+/);

        // Column-aligned VUnit and VIllegalData
        var vUnits    = yokogawaColAlignedValues(yokogawaHdrOptLine(gd, 'VUnit'), colPos, nTraces);
        var vIllegals = yokogawaColAlignedValues(yokogawaHdrOptLine(gd, 'VIllegalData'), colPos, nTraces);

        var traces = [];
        for (var ti = 0; ti < nTraces; ti++) {
            var vdtCode = ti < vdtypeToks.length ? vdtypeToks[ti] : 'IS2';
            var byteNum = 2;
            var isSigned = true;
            var isFloat = false;
            var isLogic = false;
            var k = vdtCode.charAt(0).toUpperCase();
            var sub = vdtCode.charAt(1).toUpperCase();
            if (k === 'I' || k === 'F') {
                byteNum = parseInt(vdtCode.substring(2), 10) || 2;
                isSigned = sub === 'S';
                isFloat = k === 'F';
            } else if (k === 'B') {
                byteNum = parseInt(vdtCode.substring(1), 10) || 2;
                isLogic = true;
                isSigned = false;
            }

            var vIllegalRaw = vIllegals[ti] ? parseInt(vIllegals[ti], 10) : null;

            traces.push({
                name:        ti < traceNames.length ? traceNames[ti] : ('CH' + (ti + 1)),
                blockSize:   ti < blockSizes.length ? blockSizes[ti] : 0,
                vResolution: ti < vResolutions.length ? vResolutions[ti] : 1.0,
                vOffset:     ti < vOffsets.length ? vOffsets[ti] : 0.0,
                vUnit:       (vUnits[ti] && vUnits[ti] !== 'VUnit') ? vUnits[ti] : 'V',
                hResolution: ti < hResolutions.length ? hResolutions[ti] : 1e-9,
                hOffset:     ti < hOffsets.length ? hOffsets[ti] : 0.0,
                byteNum:     byteNum,
                isSigned:    isSigned,
                isFloat:     isFloat,
                isLogic:     isLogic,
                vIllegal:    isNaN(vIllegalRaw) ? null : vIllegalRaw,
            });
        }

        info.groups.push({ traceNumber: nTraces, blockNumber: nBlocks, traces: traces });
    }

    return info;
}

function yokogawaWvfByteOffset(hdr, tgtG, tgtT, tgtB) {
    var fmt = (hdr.dataFormat || 'TRACE').toUpperCase();
    var off = hdr.dataOffset || 0;
    var groups = hdr.groups;

    if (fmt === 'TRACE') {
        for (var g = 0; g < groups.length; g++) {
            var grp = groups[g];
            var nb = grp.blockNumber;
            for (var t = 0; t < grp.traces.length; t++) {
                var tr = grp.traces[t];
                var w = tr.byteNum;
                var s = tr.blockSize;
                if (g === tgtG && t === tgtT) {
                    return off + tgtB * s * w;
                }
                off += s * nb * w;
            }
        }
    } else { // BLOCK
        for (var bg = 0; bg < groups.length; bg++) {
            var bgrp = groups[bg];
            var bnb = bgrp.blockNumber;
            for (var bb = 0; bb < bnb; bb++) {
                for (var bt = 0; bt < bgrp.traces.length; bt++) {
                    var btr = bgrp.traces[bt];
                    if (bg === tgtG && bt === tgtT && bb === tgtB) {
                        return off;
                    }
                    off += btr.blockSize * btr.byteNum;
                }
            }
        }
    }
    throw new Error('Yokogawa .wvf: (group=' + tgtG + ', trace=' + tgtT + ', block=' + tgtB + ') not found.');
}

async function parseYokogawaHdrWvf(buffer, filename, fileMap) {
    var hdrText = decodeUtf8Bytes(new Uint8Array(buffer));
    var hdr = yokogawaParseHdrText(hdrText);

    var wvfName = lowerFilename(filename).replace(/\.hdr$/i, '.wvf');
    var wvfFile = fileMap ? fileMap[wvfName] : null;
    if (!wvfFile) {
        throw new Error(
            'Companion .wvf file not found for ' + filename + '. ' +
            'Drop both the .hdr and .wvf files together.'
        );
    }
    var wvfBuffer = await readBrowserFileAsArrayBuffer(wvfFile);
    return yokogawaExtractChannels(hdr, wvfBuffer, filename);
}

function yokogawaExtractChannels(hdr, wvfBuffer, filename) {
    var isLe = hdr.endian.toUpperCase() !== 'BIG';
    var channels = [];

    // Show the first history block of the first group, as the Python library does
    var traces = hdr.groups.length ? hdr.groups[0].traces : [];
    for (var t = 0; t < traces.length; t++) {
        var tr = traces[t];
        var n = tr.blockSize;
        if (n <= 0) { continue; }

        var byteOff = yokogawaWvfByteOffset(hdr, 0, t, 0);
        var byteLen = n * tr.byteNum;
        if (byteOff + byteLen > wvfBuffer.byteLength) {
            throw new Error(
                'Yokogawa .wvf: trace ' + tr.name + ' data extends beyond end of file.'
            );
        }

        var view = new DataView(wvfBuffer, byteOff, byteLen);
        var volts = new Float64Array(n);
        var times = new Float64Array(n);
        var vr = tr.vResolution;
        var vo = tr.vOffset;
        var hr = tr.hResolution;
        var ho = tr.hOffset;
        var ill = tr.vIllegal;

        for (var i = 0; i < n; i++) {
            times[i] = ho + hr * i;
            var raw;
            if (tr.isFloat) {
                raw = tr.byteNum === 4
                    ? view.getFloat32(i * tr.byteNum, isLe)
                    : view.getFloat64(i * tr.byteNum, isLe);
                volts[i] = raw * vr + vo;
            } else {
                raw = tr.byteNum === 1
                    ? (tr.isSigned ? view.getInt8(i)         : view.getUint8(i))
                    : tr.byteNum === 2
                        ? (tr.isSigned ? view.getInt16(i * 2, isLe) : view.getUint16(i * 2, isLe))
                        : (tr.isSigned ? view.getInt32(i * 4, isLe) : view.getUint32(i * 4, isLe));
                if (ill !== null && raw === ill) {
                    volts[i] = NaN;
                } else {
                    volts[i] = raw * vr + vo;
                }
            }
        }

        var slot = channels.length;
        var voltPerDiv = (tr.vResolution * 32768) / 5.0;
        channels.push({
            name:           tr.name,
            color:          CH_COLORS[slot % CH_COLORS.length],
            times:          times,
            volts:          volts,
            raw:            proxyRawFromCalibrated(volts),
            channelNumber:  t + 1,
            points:         n,
            coupling:       'DC',
            voltPerDiv:     voltPerDiv || 1.0,
            voltOffset:     tr.vOffset,
            probeValue:     1.0,
            inverted:       false,
            timeScale:      n > 1 ? (times[n - 1] - times[0]) / 10.0 : 1e-3,
            timeOffset:     ho,
            secondsPerPoint: hr,
        });
    }

    return {
        format:       'Yokogawa WVF',
        fileModel:    hdr.model || 'Yokogawa',
        userModel:    'Yokogawa',
        parserModel:  'yokogawa_wvf',
        firmware:     'unknown',
        triggerInfo:  null,
        channels:     channels,
    };
}

// ---------------------------------------------------------------------------

function loadFiles(fileSet) {
    var files = Array.prototype.slice.call(fileSet || []);
    if (!files.length) {
        return;
    }

    var fileMap = buildSelectedFileMap(files);
    files = files.filter(function(file) {
        return !shouldSkipRohdeSchwarzPayload(file, fileMap)
            && !shouldSkipYokogawaWvf(file, fileMap);
    });

    function next(index) {
        if (index >= files.length) {
            return;
        }
        loadFile(files[index], fileMap, function() {
            next(index + 1);
        });
    }

    next(0);
}

function loadFile(file, fileMap, done) {
    var reader = new FileReader();
    reader.onload = async function(e) {
        try {
            addLoadedFile(await detectAndParse(e.target.result, file.name, fileMap), file.name);
        } catch (err) {
            showError(String(err.message || err));
        }
        if (done) {
            done();
        }
    };
    reader.onerror = function() {
        showError('Could not read ' + file.name + '.');
        if (done) {
            done();
        }
    };
    reader.readAsArrayBuffer(file);
}

function addLoadedFile(result, filename) {
    if (result.channels.length === 0) {
        showError('No enabled channels found in ' + filename + '.');
        return;
    }

    result.channels.forEach(function(ch) {
        var appearance = allocateTraceAppearance();
        ch.color = appearance.color;
        ch.lineStyle = appearance.lineStyle;
        ch.lineDash = appearance.lineDash;
        ch.lineCap = appearance.lineCap;
    });

    loadedFiles.push({
        id: nextFileId++,
        filename: filename,
        stem: stemForFilename(filename),
        result: result,
        channelEnabled: result.channels.map(function() {
            return true;
        }),
    });
    activeFileId = loadedFiles[loadedFiles.length - 1].id;
    hideError();
    refreshView();
}

function updateChannelColor(fileId, channelIndex, color) {
    var normalized = normalizeColor(color, '');
    if (!normalized) {
        return;
    }

    for (var i = 0; i < loadedFiles.length; i++) {
        if (loadedFiles[i].id === fileId && loadedFiles[i].result.channels[channelIndex]) {
            loadedFiles[i].result.channels[channelIndex].color = normalized;
            break;
        }
    }
    refreshView();
}

function showError(msg) {
    errorBoxMessage.textContent = 'Error: ' + msg;
    errorBox.classList.add('visible');
    errorBox.setAttribute('aria-hidden', 'false');
    if (!loadedFiles.length) {
        dropZone.classList.remove('hidden');
        scopeCanvas.classList.remove('visible');
    }
    updateStatus('Error: ' + msg);
}

window.addEventListener('resize', function() {
    hideChannelTooltip();
    if (loadedFiles.length) {
        refreshView();
    }
});
