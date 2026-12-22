"""Snapshot tests for Rigol 1000D-family `wfmconvert info` output."""

import struct
from pathlib import Path

import numpy as np
import pytest
from cli_helpers import assert_wfmconvert_info_snapshot

import RigolWFM.wfm


def test_wfmconvert_d_info_matches_snapshot():
    """`wfmconvert D info` should match the checked-in snapshot output."""
    assert_wfmconvert_info_snapshot("D", "DS1102D-A", "d")


def test_ds1000d_probe_is_divided_out(tmp_path: Path) -> None:
    """The scale in the file includes a 10x probe only for the DS1000D."""
    data = bytearray(Path("tests/files/wfm/DS1102D-A.wfm").read_bytes())
    for offset in (44, 68):
        assert struct.unpack_from("<f", data, offset) == (1.0,)
        struct.pack_into("<f", data, offset, 10.0)
    path = tmp_path / "probe.wfm"
    path.write_bytes(data)

    expected = RigolWFM.wfm.Wfm.from_file("tests/files/wfm/DS1102D-A.wfm", "D").channels
    as_d = RigolWFM.wfm.Wfm.from_file(str(path), "D").channels
    as_e = RigolWFM.wfm.Wfm.from_file(str(path), "E").channels
    for reference, d_channel, e_channel in zip(expected, as_d, as_e):
        assert d_channel.probe_value == 10
        assert d_channel.volt_per_division == pytest.approx(reference.volt_per_division)
        np.testing.assert_allclose(d_channel.volts, reference.volts, atol=1e-12)
        np.testing.assert_allclose(e_channel.volts, 10 * reference.volts, atol=1e-12)
