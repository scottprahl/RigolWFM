"""Tests for Siglent waveform binary parsing."""

import struct
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

import RigolWFM.channel
import RigolWFM.siglent
import RigolWFM.wfm

_ANALOG_8 = bytes([128, 153, 103, 128])
_ANALOG_8_V4 = bytes([128, 158, 98, 128])
_ANALOG_16_LE = struct.pack("<4H", 32768, 32798, 32738, 32768)


def _put(buf: bytearray, offset: int, data: bytes) -> None:
    buf[offset : offset + len(data)] = data


def _ascii(text: str, size: int) -> bytes:
    return text.encode("ascii")[:size].ljust(size, b"\x00")


def _scaled16(value: float, magnitude: int, unit: int) -> bytes:
    return struct.pack("<dII", value, magnitude, unit)


def _scaled40(value: float, magnitude: int, basic_unit: int) -> bytes:
    return struct.pack("<dI7I", value, magnitude, basic_unit, 1, 1, 0, 1, 0, 1)


def _scaled16x4(value: float, magnitude: int, unit: int) -> bytes:
    return b"".join(_scaled16(value, magnitude, unit) for _ in range(4))


def _scaled40x4(value: float, magnitude: int, basic_unit: int) -> bytes:
    return b"".join(_scaled40(value, magnitude, basic_unit) for _ in range(4))


def _build_siglent_old_platform() -> bytes:
    buf = bytearray(0x1470 + len(_ANALOG_8))
    _put(buf, 0xBC, struct.pack("<4f", 1000.0, 1000.0, 1000.0, 1000.0))
    _put(buf, 0xDC, struct.pack("<4i", 220, 220, 220, 220))
    _put(buf, 0x100, struct.pack("<4i", 1, 0, 0, 0))
    _put(buf, 0x248, struct.pack("<i", 9))
    _put(buf, 0x1470, _ANALOG_8)
    return bytes(buf)


def _build_siglent_v0_1() -> bytes:
    buf = bytearray(0x8A60 + len(_ANALOG_8))
    _put(buf, 0x44, struct.pack("<i", 1))
    _put(buf, 0xC0, struct.pack("<i", 0))
    _put(buf, 0x13C, struct.pack("<i", 0))
    _put(buf, 0x1B8, struct.pack("<i", 0))
    _put(buf, 0x90, _scaled16(1.0, 8, 0))
    _put(buf, 0x10C, _scaled16(1.0, 8, 0))
    _put(buf, 0x188, _scaled16(1.0, 8, 0))
    _put(buf, 0x204, _scaled16(1.0, 8, 0))
    _put(buf, 0xA0, _scaled16(0.0, 8, 0))
    _put(buf, 0x11C, _scaled16(0.0, 8, 0))
    _put(buf, 0x198, _scaled16(0.0, 8, 0))
    _put(buf, 0x214, _scaled16(0.0, 8, 0))
    _put(buf, 0xA84, _scaled16(1.0, 6, 14))
    _put(buf, 0xA94, _scaled16(0.0, 8, 14))
    _put(buf, 0xAA4, struct.pack("<I", 4))
    _put(buf, 0xAA8, _scaled16(1.0, 10, 15))
    _put(buf, 0x8A60, _ANALOG_8)
    return bytes(buf)


def _build_siglent_v0_2() -> bytes:
    buf = bytearray(0x932C + len(_ANALOG_8))
    _put(buf, 0x44, struct.pack("<i", 1))
    _put(buf, 0xE8, struct.pack("<i", 0))
    _put(buf, 0x18C, struct.pack("<i", 0))
    _put(buf, 0x230, struct.pack("<i", 0))
    _put(buf, 0xB4, _scaled16(1.0, 8, 0))
    _put(buf, 0x158, _scaled16(1.0, 8, 0))
    _put(buf, 0x1FC, _scaled16(1.0, 8, 0))
    _put(buf, 0x2A0, _scaled16(1.0, 8, 0))
    _put(buf, 0xC4, _scaled16(0.0, 8, 0))
    _put(buf, 0x168, _scaled16(0.0, 8, 0))
    _put(buf, 0x20C, _scaled16(0.0, 8, 0))
    _put(buf, 0x2B0, _scaled16(0.0, 8, 0))
    _put(buf, 0xDB8, _scaled16(1.0, 6, 14))
    _put(buf, 0xDC8, _scaled16(0.0, 8, 14))
    _put(buf, 0xDD8, struct.pack("<I", 4))
    _put(buf, 0xDDC, _scaled16(1.0, 10, 15))
    _put(buf, 0x932C, _ANALOG_8)
    return bytes(buf)


def _build_siglent_v1() -> bytes:
    buf = bytearray(0x800 + len(_ANALOG_8))
    _put(buf, 0x00, struct.pack("<4i", 1, 0, 0, 0))
    _put(buf, 0x10, _scaled16x4(1.0, 8, 0))
    _put(buf, 0x50, _scaled16x4(0.0, 8, 0))
    _put(buf, 0xD4, _scaled16(1.0, 6, 14))
    _put(buf, 0xE4, _scaled16(0.0, 8, 14))
    _put(buf, 0xF4, struct.pack("<I", 4))
    _put(buf, 0xF8, _scaled16(1.0, 10, 15))
    _put(buf, 0x800, _ANALOG_8)
    return bytes(buf)


def _build_siglent_v2() -> bytes:
    buf = bytearray(0x800 + len(_ANALOG_8))
    _put(buf, 0x00, struct.pack("<I", 2))
    _put(buf, 0x04, struct.pack("<4i", 1, 0, 0, 0))
    _put(buf, 0x14, _scaled40x4(1.0, 8, 0))
    _put(buf, 0xB4, _scaled40x4(0.0, 8, 0))
    _put(buf, 0x198, _scaled40(1.0, 6, 0))
    _put(buf, 0x1C0, _scaled40(0.0, 8, 0))
    _put(buf, 0x1E8, struct.pack("<I", 4))
    _put(buf, 0x1EC, _scaled40(1.0, 10, 7))
    _put(buf, 0x240, struct.pack("<4d", 1.0, 1.0, 1.0, 1.0))
    _put(buf, 0x260, b"\x00")
    _put(buf, 0x800, _ANALOG_8)
    return bytes(buf)


def _build_siglent_v3() -> bytes:
    buf = bytearray(0x800 + len(_ANALOG_16_LE))
    _put(buf, 0x00, struct.pack("<I", 3))
    _put(buf, 0x04, struct.pack("<4i", 1, 0, 0, 0))
    _put(buf, 0x14, _scaled40x4(1.0, 8, 0))
    _put(buf, 0xB4, _scaled40x4(0.0, 8, 0))
    _put(buf, 0x198, _scaled40(1.0, 6, 0))
    _put(buf, 0x1C0, _scaled40(2.0, 6, 0))
    _put(buf, 0x1E8, struct.pack("<I", 4))
    _put(buf, 0x1EC, _scaled40(1.0, 10, 7))
    _put(buf, 0x240, struct.pack("<4d", 1.0, 1.0, 1.0, 1.0))
    _put(buf, 0x260, b"\x01")
    _put(buf, 0x261, b"\x00")
    _put(buf, 0x268, struct.pack("<i", 10))
    _put(buf, 0x26C, struct.pack("<4i", 30, 30, 30, 30))
    _put(buf, 0x800, _ANALOG_16_LE)
    return bytes(buf)


def _build_siglent_v4() -> bytes:
    buf = bytearray(0x1000 + len(_ANALOG_8_V4))
    _put(buf, 0x00, struct.pack("<I", 4))
    _put(buf, 0x04, struct.pack("<I", 0x1000))
    _put(buf, 0x08, struct.pack("<4i", 1, 0, 0, 0))
    _put(buf, 0x18, _scaled40x4(1.0, 8, 0))
    _put(buf, 0xB8, _scaled40x4(0.0, 8, 0))
    _put(buf, 0x19C, _scaled40(1.0, 6, 0))
    _put(buf, 0x1C4, _scaled40(2.0, 6, 0))
    _put(buf, 0x1EC, struct.pack("<I", 4))
    _put(buf, 0x1F0, _scaled40(1.0, 10, 7))
    _put(buf, 0x244, struct.pack("<4d", 1.0, 1.0, 1.0, 1.0))
    _put(buf, 0x264, b"\x00")
    _put(buf, 0x265, b"\x00")
    _put(buf, 0x26C, struct.pack("<i", 10))
    _put(buf, 0x270, struct.pack("<4i", 30, 30, 30, 30))
    _put(buf, 0x1000, _ANALOG_8_V4)
    return bytes(buf)


def _build_siglent_v5() -> bytes:
    buf = bytearray(0x1BA2)
    _put(buf, 0x00, struct.pack("<I", 5))
    _put(buf, 0x76, struct.pack("<i", 1))
    _put(buf, 0xF0, struct.pack("<i", 0))
    _put(buf, 0x194, struct.pack("<i", 0))
    _put(buf, 0x238, struct.pack("<i", 0))
    _put(buf, 0xAB, _scaled16(1.0, 8, 0))
    _put(buf, 0x160, _scaled16(1.0, 8, 0))
    _put(buf, 0x204, _scaled16(1.0, 8, 0))
    _put(buf, 0x2A8, _scaled16(1.0, 8, 0))
    _put(buf, 0xBC, _scaled16(0.0, 8, 0))
    _put(buf, 0x170, _scaled16(0.0, 8, 0))
    _put(buf, 0x214, _scaled16(0.0, 8, 0))
    _put(buf, 0x2B8, _scaled16(0.0, 8, 0))
    _put(buf, 0x1B68, _scaled16(1.0, 6, 14))
    _put(buf, 0x1B78, _scaled16(0.0, 8, 14))
    _put(buf, 0x1B88, struct.pack("<I", 4))
    _put(buf, 0x1B92, _scaled16(1.0, 10, 15))
    _put(buf, 0x800, _ANALOG_8)
    return bytes(buf)


def _build_siglent_v6() -> bytes:
    file_header = (
        struct.pack("<IHH", 6, 108, 0)
        + _ascii("SDS1002X-E", 32)
        + _ascii("SN000001", 32)
        + _ascii("V1.3.27", 32)
        + struct.pack("<I", 1)
    )
    waveform_header = (
        struct.pack("<IIIHH", 0, 264, 0, 0, 1)
        + _ascii("CH1", 16)
        + _ascii("2026 03 29", 16)
        + _ascii("12-00-00 000000000", 32)
        + struct.pack("<4d", 1.0e-6, 0.0, 0.0, 1.0e-6)
        + struct.pack("<8I", *([0] * 8))
        + _ascii("s", 16)
        + struct.pack("<4d", 1.0, 0.0, 128.0, 0.04)
        + struct.pack("<8I", *([0] * 8))
        + _ascii("V", 16)
        + struct.pack("<IIQQ", 0, 0, 4, 4)
    )
    return file_header + waveform_header + _ANALOG_8


_LOW_LEVEL_CASES = [
    ("old", _build_siglent_old_platform, lambda raw: raw.ch_on.entries == [1, 0, 0, 0]),
    ("v0_1", _build_siglent_v0_1, lambda raw: int(raw.wave_length) == 4),
    ("v0_2", _build_siglent_v0_2, lambda raw: int(raw.wave_length) == 4),
    ("v1", _build_siglent_v1, lambda raw: raw.ch_on.entries == [1, 0, 0, 0]),
    ("v2", _build_siglent_v2, lambda raw: int(raw.version) == 2),
    ("v3", _build_siglent_v3, lambda raw: raw.ch_vert_code_per_div.entries[0] == 30),
    ("v4", _build_siglent_v4, lambda raw: int(raw.data_offset_byte) == 0x1000),
    ("v5", _build_siglent_v5, lambda raw: int(raw.version) == 5 and int(raw.wave_length) == 4),
    (
        "v6",
        _build_siglent_v6,
        lambda raw: int(raw.file_header.version) == 6 and int(raw.waveforms[0].header.data_number) == 4,
    ),
]

_NORMALIZED_CASES = [
    ("v0_1", _build_siglent_v0_1, "Siglent V0.1", -7.0e-6, 1.0e-6, [0.0, 1.0, -1.0, 0.0]),
    ("v0_2", _build_siglent_v0_2, "Siglent V0.2", -7.0e-6, 1.0e-6, [0.0, 1.0, -1.0, 0.0]),
    ("v1", _build_siglent_v1, "Siglent V1.0", -7.0e-6, 1.0e-6, [0.0, 1.0, -1.0, 0.0]),
    ("v2", _build_siglent_v2, "Siglent V2.0", -7.0e-6, 1.0e-6, [0.0, 1.0, -1.0, 0.0]),
    ("v3", _build_siglent_v3, "Siglent V3.0", -7.0e-6, 1.0e-6, [0.0, 1.0, -1.0, 0.0]),
    ("v4", _build_siglent_v4, "Siglent V4.0", -7.0e-6, 1.0e-6, [0.0, 1.0, -1.0, 0.0]),
    ("v5", _build_siglent_v5, "Siglent V5.0", -7.0e-6, 1.0e-6, [0.0, 1.0, -1.0, 0.0]),
    ("v6", _build_siglent_v6, "SDS1002X-E", 0.0, 1.0e-6, [0.0, 1.0, -1.0, 0.0]),
]


@pytest.mark.parametrize("revision, builder, checker", _LOW_LEVEL_CASES)
def test_siglent_low_level_parsers_cover_all_documented_revisions(tmp_path, revision, builder, checker):
    """Every documented Siglent waveform revision should have a low-level parser."""
    path = tmp_path / f"{revision}.bin"
    path.write_bytes(builder())

    assert RigolWFM.siglent.detect_revision(str(path)) == revision
    detected_revision, raw = RigolWFM.siglent.parse_low_level(str(path))

    assert detected_revision == revision
    assert checker(raw)


@pytest.mark.parametrize("revision, builder, _checker", _LOW_LEVEL_CASES)
def test_siglent_detect_model_recognizes_documented_revisions(tmp_path, revision, builder, _checker):
    """`detect_model()` should recognize Siglent revisions from synthetic fixtures."""
    path = tmp_path / f"{revision}.bin"
    path.write_bytes(builder())

    expected = "SiglentOld" if revision == "old" else "Siglent"
    assert RigolWFM.wfm.detect_model(str(path)) == expected


@pytest.mark.parametrize("revision, builder, expected_model, x0, dt, expected_volts", _NORMALIZED_CASES)
def test_siglent_supported_revisions_round_trip_through_wfm(
    tmp_path,
    revision,
    builder,
    expected_model,
    x0,
    dt,
    expected_volts,
):
    """Supported Siglent revisions should normalize into calibrated waveforms."""
    path = tmp_path / f"{revision}.bin"
    path.write_bytes(builder())

    waveform = RigolWFM.wfm.Wfm.from_file(str(path))
    explicit = RigolWFM.wfm.Wfm.from_file(str(path), "Siglent")

    assert waveform.user_name == "auto"
    assert waveform.parser_name == "siglent_bin"
    assert waveform.header_name == expected_model
    assert explicit.header_name == expected_model
    assert [channel.channel_number for channel in waveform.channels] == [1]

    channel = waveform.channels[0]
    assert channel.times is not None
    assert channel.volts is not None
    np.testing.assert_allclose(channel.volts, expected_volts)
    assert channel.times[0] == pytest.approx(x0)
    assert channel.times[1] - channel.times[0] == pytest.approx(dt)


def test_siglent_old_platform_is_detectable_but_not_normalized(tmp_path):
    """Old-platform Siglent files should fail loudly in the high-level adapter."""
    path = tmp_path / "old.bin"
    path.write_bytes(_build_siglent_old_platform())

    assert RigolWFM.wfm.detect_model(str(path)) == "SiglentOld"
    with pytest.raises(ValueError, match="does not normalize"):
        RigolWFM.wfm.Wfm.from_file(str(path))


_ROOT = Path(__file__).resolve().parents[1]

# Real SDS814X HD captures of known levels. These pin the V4.0 conversion to hardware:
# the vendor PDF's "+ vert_offset" and an unapplied probe factor both land far outside
# these tolerances.
_V4_KNOWN_LEVEL_CASES = [
    ("SDS814X-3v0-probe1x.bin", 3.0, 1.0),  # 3.0 V line, 1x probe, 1 V/div
    ("SDS814X-3v0-probe10x.bin", 3.0, 1.0),  # same line, 10x probe, 0.1 V/div stored
    ("SDS814X-4v5-dc.bin", 4.5, 0.2),  # flat 4.5 V DC, 0 V far off-screen, 10x probe
]


@pytest.mark.parametrize("file_name, expected_high, expected_volt_per_division", _V4_KNOWN_LEVEL_CASES)
def test_siglent_v4_known_levels(file_name, expected_high, expected_volt_per_division):
    """V4.0 captures of known levels decode to the expected voltages."""
    waveform = RigolWFM.wfm.Wfm.from_file(str(_ROOT / "tests" / "files" / "bin" / file_name), model="auto")
    channel = waveform.channels[0]
    volts = np.asarray(channel.volts)
    high = float(np.median(volts[volts >= (volts.min() + volts.max()) / 2.0]))
    assert high == pytest.approx(expected_high, abs=0.1)
    # the reported scale must describe the probe-scaled volts, not the stored volt_div
    assert channel.volt_per_division == pytest.approx(expected_volt_per_division, rel=1e-6)


# The amps, math and zoom captures below come from the SDS814X HD fixtures in
# https://github.com/vindavs/siglent-bin (MIT), whose SPEC.md records the bench
# conditions each one was taken under.
def _v4_channel(file_name, index=0):
    """Load one normalized channel from a real V4.0 capture."""
    waveform = RigolWFM.wfm.Wfm.from_file(str(_ROOT / "tests" / "files" / "bin" / file_name), model="auto")
    return waveform.channels[index]


def test_siglent_v4_reads_the_unit_descriptor():
    """A capture taken in amps display mode reports amps, not volts."""
    channel = _v4_channel("SDS814X-amps-300ma.bin")
    volts = np.asarray(channel.volts)
    high = float(np.median(volts[volts >= (volts.min() + volts.max()) / 2.0]))

    assert channel.unit == RigolWFM.channel.UnitEnum.a
    # in amps mode the probe field holds a 1/(V/A) factor, giving the scope's reading
    assert high == pytest.approx(0.3, abs=0.01)


def test_siglent_v4_volt_descriptor_still_reads_as_volts():
    """An ordinary voltage capture keeps its volt unit."""
    assert _v4_channel("SDS814X-3v0-probe1x.bin").unit == RigolWFM.channel.UnitEnum.v


@pytest.mark.parametrize(
    "words, expected",
    [
        ((0, 1, 1, 0, 1, 0, 1), RigolWFM.channel.UnitEnum.v),
        ((0, 0, 1, 1, 1, 0, 1), RigolWFM.channel.UnitEnum.a),
        ((0, 1, 1, 1, 1, 0, 1), RigolWFM.channel.UnitEnum.w),
        ((0, 0, 1, 0, 1, 1, 1), RigolWFM.channel.UnitEnum.u),  # seconds
        ((5, 0, 0, 0, 0, 0, 0), RigolWFM.channel.UnitEnum.v),  # Vdc names volts outright
        ((3, 0, 0, 0, 0, 0, 0), RigolWFM.channel.UnitEnum.u),  # dB
        ((0, 1, 0, 0, 0, 0, 0), RigolWFM.channel.UnitEnum.u),  # zero denominators
    ],
)
def test_siglent_unit_descriptor_mapping(words, expected):
    """The seven-word unit descriptor maps onto the units the library can express."""
    assert RigolWFM.siglent._unit_from_words(words) == expected


def test_siglent_v4_math_trace_is_detected_and_scaled():
    """A math (F1) save has no analog channel enabled but still normalizes."""
    math_trace = _v4_channel("SDS814X-math-f1.bin")
    source = _v4_channel("SDS814X-math-c1.bin")

    assert math_trace.name == "F1"
    assert math_trace.unit == RigolWFM.channel.UnitEnum.v
    assert math_trace.volt_per_division == pytest.approx(10.0)
    assert math_trace.probe_value == pytest.approx(1.0)  # math traces carry no probe factor

    # F1 = invert(C1 + C1), so it must track -2x its companion channel save to
    # within the one math code (10 V/div over 7680 codes/div) that separates them.
    difference = np.abs(np.asarray(math_trace.volts) + 2.0 * np.asarray(source.volts))
    assert difference.max() < 2.0 * 10.0 / 7680.0


def test_siglent_v4_zoom_save_uses_the_zoom_timebase():
    """A zoom (Z1) save times its samples with the zoom window, not the main sweep."""
    channel = _v4_channel("SDS814X-zoom-z1.bin")
    times = np.asarray(channel.times)

    # zoom window: 2 ms/div over 10 divisions, centered at +15 ms
    assert len(times) == 200
    assert times[0] == pytest.approx(0.015 - 0.010, abs=1e-9)
    assert times[-1] - times[0] == pytest.approx(0.020 - 1e-4, abs=1e-9)


# ---------------------------------------------------------------------------
# Damaged and unusual files
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("size", [10, 0x100, 0x200, 0x300, 0xB00, 0xE00, 0x2000])
def test_siglent_other_files_are_not_recognized(size):
    """Files of any length can be checked."""
    with pytest.raises(ValueError, match="Unrecognized"):
        RigolWFM.siglent.detect_revision_from_bytes(b"\xff" * size, size)


def test_siglent_header_fields_past_the_end():
    """Fields that are cut off do not match."""
    assert not RigolWFM.siglent._looks_like_scaled_value_16(bytes(20), 8)
    assert not RigolWFM.siglent._looks_like_data_with_unit(bytes(40), 8)
    assert RigolWFM.siglent._v4_math_sample_count(bytes(0x300)) == 0


def test_siglent_unknown_revision(tmp_path, monkeypatch):
    """A revision without a parser is rejected."""
    path = tmp_path / "a.bin"
    path.write_bytes(_build_siglent_v1())
    monkeypatch.setattr(RigolWFM.siglent, "detect_revision", lambda _name: "v9")
    with pytest.raises(ValueError, match="Unsupported Siglent revision: v9"):
        RigolWFM.siglent.from_file(str(path))
    monkeypatch.setattr(RigolWFM.siglent, "parse_low_level", lambda _name: ("v9", None))
    with pytest.raises(ValueError, match="Unsupported Siglent revision: v9"):
        RigolWFM.siglent.from_file(str(path))


@pytest.mark.parametrize("words", [None, ("volts",) * 7, (0, 1, 1)])
def test_siglent_unreadable_unit(words):
    """A damaged unit is unknown."""
    assert RigolWFM.siglent._unit_from_words(words) == RigolWFM.channel.UnitEnum.u


def test_siglent_sample_widths():
    """Samples have one, two, or four bytes."""
    decode = RigolWFM.siglent._decode_integer_codes
    codes = decode(struct.pack(">2I", 1, 0xFF000000), 4, ">")
    np.testing.assert_array_equal(codes, [1, 0xFF000000])
    np.testing.assert_array_equal(RigolWFM.siglent._raw_proxy_from_codes(codes, 4), [0, 255])
    assert RigolWFM.siglent._raw_proxy_from_codes(codes[:0], 4).size == 0
    with pytest.raises(ValueError, match="3 bytes"):
        decode(bytes(3), 3, "<")


def _normalized(**changes):
    """Normalize two channels of four one-byte samples."""
    settings = {
        "revision": "V1.0",
        "model": "Siglent",
        "payload": bytes([128, 153, 103, 128, 128, 128, 128, 153]),
        "enabled": [True, False, True, False],
        "volt_divs": [1.0, 1.0, 2.0, 1.0],
        "vert_offsets": [0.0] * 4,
        "probes": [1.0] * 4,
        "wave_length": 4,
        "sample_rate": 1e6,
        "x_origin": 0.0,
        "code_per_divs": [25.0] * 4,
    }
    return RigolWFM.siglent._normalized_waveform(**(settings | changes))


def test_siglent_two_channels():
    """The samples of the enabled channels follow each other."""
    header = _normalized().header
    np.testing.assert_allclose(header.channel_data[0], [0, 1, -1, 0])
    assert header.channel_data[1] is None
    np.testing.assert_allclose(header.channel_data[2], [0, 0, 0, 2])


@pytest.mark.parametrize(
    "changes, message",
    [
        ({"sample_rate": 0}, "sample rate"),
        ({"wave_length": 0}, "waveform length"),
        ({"enabled": [False] * 4}, "does not enable"),
        ({"payload": bytes(5)}, "too short"),
        ({"code_per_divs": [0.0] * 4}, "channel 1 has a non-positive code_per_div"),
    ],
)
def test_siglent_damaged_settings(changes, message):
    """Each problem has its own message."""
    with pytest.raises(ValueError, match=message):
        _normalized(**changes)


def test_siglent_math_traces_use_free_channels():
    """Math traces that do not fit are left out."""
    trace = RigolWFM.siglent._MathTrace("F1", 2, 1.0, 0.0, 25.0, 1e-6, RigolWFM.channel.UnitEnum.v)
    header = _normalized(payload=bytes([128] * 16), math_traces=[trace, trace, trace]).header
    assert [ch.name for ch in header.ch] == ["CH1", "F1", "CH3", "F1"]
    with pytest.raises(ValueError, match="math trace F1"):
        _normalized(payload=bytes(16), math_traces=[trace._replace(code_per_div=0.0)])


def _v6_waveform(label="CH1", index=1, points=4, size=4):
    """Return one waveform of a V6.0 file."""
    header = SimpleNamespace(
        channel_index=index,
        label=label,
        data_number=points,
        data_bytes=size,
        vert_origin_pos=128,
        vert_interval=0.04,
        vert_scale=1.0,
        hori_origin_pos=0.0,
        hori_interval=1e-6,
    )
    return SimpleNamespace(header=header, data_raw=bytes([128] * size))


@pytest.mark.parametrize(
    "label, index, slot",
    [("", 3, 2), ("", 0, 0), ("CH2", 9, 1), ("CH8", 9, None), ("CHX", 9, None), ("MATH", 9, None)],
)
def test_siglent_v6_channels(label, index, slot):
    """The index chooses the channel, or else the label."""
    assert RigolWFM.siglent._v6_slot(_v6_waveform(label, index).header) == slot


def _v6_file(*waveforms):
    """Return a V6.0 file."""
    return SimpleNamespace(
        file_header=SimpleNamespace(module="SDS", serial="", software_version=""), waveforms=waveforms
    )


def test_siglent_v6_skips_other_waveforms():
    """Waveforms without samples or a channel are left out."""
    raw = _v6_file(_v6_waveform("MATH", 9), _v6_waveform(index=2, points=0), _v6_waveform(index=3))
    header = RigolWFM.siglent._normalize_v6(raw).header
    assert [ch.enabled for ch in header.ch] == [False, False, True, False]


@pytest.mark.parametrize(
    "waveforms, message",
    [
        ([_v6_waveform(), _v6_waveform()], "multiple waveform records"),
        ([_v6_waveform(size=5)], "does not divide evenly"),
        ([_v6_waveform(size=12)], "Unsupported Siglent V6.0 sample width"),
        ([_v6_waveform("MATH", 9)], "No supported analog"),
    ],
)
def test_siglent_v6_unsupported_waveforms(waveforms, message):
    """Each problem has its own message."""
    with pytest.raises(ValueError, match=message):
        RigolWFM.siglent._normalize_v6(_v6_file(*waveforms))
