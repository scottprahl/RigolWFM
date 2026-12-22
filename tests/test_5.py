"""Tests for Rigol 5000-family `.bin` waveform parsing."""

from pathlib import Path
import struct

import numpy as np
import pytest
from cli_helpers import assert_wfmconvert_info_snapshot_file
import RigolWFM.rigol_mso5000_bin
import RigolWFM.mso5000
import RigolWFM.wfm

_5_CASES = [
    (
        "MSO5000-A",
        1000,
        4.999999873689376e-06,
        0.002499999936844688,
    ),
    (
        "MSO5000-B",
        1_000_000,
        1.0000000116860974e-07,
        0.05000000058430487,
    ),
]


def _example_path(stem):
    """Return the path to a checked-in MSO5000 example file."""
    return Path("tests/files/bin") / f"{stem}.bin"


@pytest.mark.parametrize("stem, _points, _dt, _xorigin", _5_CASES)
def test_wfmconvert_5_info_matches_snapshot(stem, _points, _dt, _xorigin):
    """`wfmconvert 5 info` should match the checked-in snapshot output."""
    assert_wfmconvert_info_snapshot_file("5", _example_path(stem), "5", stem)


@pytest.mark.parametrize("stem, points, dt, xorigin", _5_CASES)
def test_bin5000_low_level_header_matches_examples(stem, points, dt, xorigin):
    """The low-level MSO5000 parser should match the shipped example headers."""
    waveform = RigolWFM.rigol_mso5000_bin.RigolMso5000Bin.from_file(str(_example_path(stem)))

    assert waveform.file_header.cookie == b"RG"
    assert waveform.file_header.n_waveforms == 4

    first = waveform.waveforms[0]
    assert first.wfm_header.header_size == 140
    assert first.wfm_header.n_pts == points
    assert first.wfm_header.x_increment == pytest.approx(dt)
    assert first.wfm_header.x_origin == pytest.approx(xorigin)
    assert first.data_header.header_size == 12
    assert first.data_header.bytes_per_point == 4
    assert first.data_header.buffer_size == points * 4


@pytest.mark.parametrize("stem, points, dt, xorigin", _5_CASES)
def test_mso5000_adapter_exposes_exact_timing(stem, points, dt, xorigin):
    """The normalized MSO5000 adapter should preserve timing and samples."""
    waveform = RigolWFM.mso5000.from_file(str(_example_path(stem)))

    assert waveform.header.model_number.startswith("MSO5")
    assert waveform.header.points == points
    assert waveform.header.seconds_per_point == pytest.approx(dt)
    assert waveform.header.x_origin == pytest.approx(xorigin)
    assert [channel.enabled for channel in waveform.header.ch] == [True] * 4


@pytest.mark.parametrize("stem, _points, dt, xorigin", _5_CASES)
def test_mso5000_time_grid_matches_sample_period(stem, _points, dt, xorigin):
    """Adjacent MSO5000 timestamps should match the reported sample period."""
    waveform = RigolWFM.wfm.Wfm.from_file(str(_example_path(stem)), "5")
    for channel in waveform.channels:
        assert channel.times[0] == pytest.approx(-xorigin)
        assert channel.times[1] - channel.times[0] == pytest.approx(dt)


def _rg01(*waveforms):
    """Return an RG01 file; each waveform is (label, type, n_pts, buffer_type, bytes_per_point, payload)."""
    body = b""
    for label, waveform_type, n_pts, buffer_type, width, payload in waveforms:
        body += struct.pack(
            "<5If3d2I16s16s24s16sdI",
            *(140, waveform_type, 1, n_pts, 0, 0.0, 0.0, 1e-6, 2e-6, 2, 1, b"", b"", b"MSO5104", label.encode()),
            *(0.0, 0),
        )
        body += struct.pack("<IHHI", 12, buffer_type, width, len(payload)) + payload
    return b"RG01" + struct.pack("<II", 12 + len(body), len(waveforms)) + body


def _analog(label, *volts):
    """Return an analog waveform for `_rg01`."""
    return (label, 1, len(volts), 1, 4, struct.pack(f"<{len(volts)}f", *volts))


def _mso5000(tmp_path, data):
    """Write and parse an MSO5000 file."""
    path = tmp_path / "a.bin"
    path.write_bytes(data)
    return RigolWFM.mso5000.from_file(str(path))


def test_mso5000_waveform_labels(tmp_path):
    """Labels choose the channel, waveforms without one use the next, and only four fit."""
    names = ["CH2", "", "CHX", "CH9", ""]
    waveforms = [_analog(name, index, index + 1) for index, name in enumerate(names)]
    header = _mso5000(tmp_path, _rg01(_analog("CH1", 9, 10), *waveforms[:1])).header
    assert [ch.enabled for ch in header.ch] == [True, True, False, False]
    header = _mso5000(tmp_path, _rg01(*[_analog("", n, n + 1) for n in range(5)])).header
    assert [data.tolist()[0] for data in header.channel_data] == [0, 1, 2, 3]
    assert [ch.name for ch in header.ch] == ["CH1", "CH2", "CH3", "CH4"]
    header = _mso5000(tmp_path, _rg01(*waveforms[2:4])).header
    assert [ch.name for ch in header.ch] == ["CHX", "CH9", "CH3", "CH4"]
    assert header.model == "MSO5104"


@pytest.mark.parametrize("lanes, mapping", [(1, "LA D7-D0"), (2, "LA D7-D0 + LA D15-D8"), (3, "3 explicit")])
def test_mso5000_logic_lanes(tmp_path, lanes, mapping):
    """Each logic waveform holds eight lines, as bytes or as floats."""
    as_bytes = ("LA", 6, 2, 6, 1, bytes([1, 2]))
    as_floats = ("LA", 6, 2, 5, 4, struct.pack("<2f", 1, 2))
    waveform = _mso5000(tmp_path, _rg01(*[as_bytes, as_floats, as_bytes][:lanes]))
    assert waveform.logic_mapping.startswith(mapping)
    assert len(waveform.logic_channels) == 8 * lanes
    for lane in range(lanes):
        np.testing.assert_array_equal(waveform.logic_channels[f"D{8 * lane}"], [1, 0])
        np.testing.assert_array_equal(waveform.logic_channels[f"D{8 * lane + 1}"], [0, 1])


@pytest.mark.parametrize(
    "waveforms, message",
    [
        ([("LA", 6, 2, 6, 2, bytes(4))], "Unsupported MSO5000 logic"),
        ([("LA", 6, 3, 6, 1, bytes(2))], "logic waveform point count"),
        ([("CH1", 1, 2, 1, 2, bytes(4))], "Unsupported MSO5000 waveform buffer"),
        ([("CH1", 1, 3, 1, 4, bytes(8))], "analog waveform point count"),
        ([_analog("CH1", 1, 2), _analog("CH2", 1, 2, 3)], "mismatched point counts"),
    ],
)
def test_mso5000_unsupported_waveforms(tmp_path, waveforms, message):
    """Each problem has its own message."""
    with pytest.raises(ValueError, match=message):
        _mso5000(tmp_path, _rg01(*waveforms))


def test_mso5000_truncated_file(tmp_path):
    """Errors from the parser are passed on."""
    with pytest.raises(EOFError):
        _mso5000(tmp_path, _rg01(_analog("CH1", 1, 2))[:-3])


@pytest.mark.parametrize(
    "values, volts_per_division, raw",
    [
        ([], 1.0, []),
        ([np.nan, np.nan], 1.0, [127, 127]),
        ([2.0, 2.0], 0.5, [127, 127]),
        ([-4.0, 0.0, 4.0], 1.0, [254, 127, 0]),
    ],
)
def test_estimates_from_calibrated_samples(values, volts_per_division, raw):
    """The display settings are guessed from the volts."""
    samples = np.array(values, dtype=np.float32)
    assert RigolWFM.mso5000._estimate_volts_per_division(samples) == pytest.approx(volts_per_division)
    np.testing.assert_array_equal(RigolWFM.mso5000._proxy_raw(samples), raw)
