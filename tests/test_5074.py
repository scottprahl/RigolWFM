"""Tests for standard MSO5074 RG01 captures handled by the MSO5000-family parser."""

from pathlib import Path
import struct

import numpy as np
import pytest
from cli_helpers import assert_wfmconvert_info_snapshot_file
import RigolWFM.mso5000
import RigolWFM.mso5074
import RigolWFM.wfm

_STANDARD_5074 = Path("tests/files/bin/MSO5074-C.bin")
_MALFORMED_5074 = [
    Path("tests/files/bin/MSO5074-A.bin"),
    Path("tests/files/bin/MSO5074-B.bin"),
]
_skip_no_standard_5074 = pytest.mark.skipif(
    not _STANDARD_5074.is_file(),
    reason="Standard MSO5074-C.bin fixture is not checked into the repo.",
)


@_skip_no_standard_5074
def test_wfmconvert_5074_info_matches_snapshot():
    """`wfmconvert 5074 info` should describe standard RG01 logic captures."""
    assert_wfmconvert_info_snapshot_file("5074", _STANDARD_5074, "5074", "MSO5074-C")


@_skip_no_standard_5074
def test_mso5000_adapter_decodes_standard_mso5074_logic_record():
    """The normal MSO5000 adapter should decode the checked-in MSO5074 logic record."""
    waveform = RigolWFM.mso5000.from_file(str(_STANDARD_5074))

    assert waveform.header.model == "MSO5074"
    assert waveform.header.points == 500_000
    assert waveform.header.seconds_per_point == pytest.approx(9.999999717180685e-10)
    assert waveform.header.x_origin == pytest.approx(0.00024930799294908823)
    assert [channel.enabled for channel in waveform.header.ch] == [False] * 4
    assert waveform.logic_mapping == "LA D7-D0"
    assert list(waveform.logic_channels) == [f"D{i}" for i in range(8)]

    np.testing.assert_array_equal(np.unique(waveform.logic_channels["D2"]), np.array([0, 1], dtype=np.uint8))
    np.testing.assert_array_equal(np.unique(waveform.logic_channels["D6"]), np.array([0], dtype=np.uint8))


@_skip_no_standard_5074
def test_wfm_from_file_accepts_5074_alias_but_uses_bin5000_parser():
    """The `5074` alias should route to the normal RG01/5000 parser."""
    alias_waveform = RigolWFM.wfm.Wfm.from_file(str(_STANDARD_5074), "5074")
    family_waveform = RigolWFM.wfm.Wfm.from_file(str(_STANDARD_5074), "5")

    assert alias_waveform.parser_name == family_waveform.parser_name == "bin5000"
    assert alias_waveform.header_name == family_waveform.header_name == "MSO5074"
    assert not alias_waveform.channels
    assert list(alias_waveform.logic_channels) == [f"D{i}" for i in range(8)]
    assert alias_waveform.logic_mapping == "LA D7-D0"
    assert alias_waveform.logic_times is not None
    assert len(alias_waveform.logic_times) == 500_000

    description = alias_waveform.describe()
    assert "Parser Model = bin5000" in description
    assert "Mapping      = LA D7-D0" in description
    assert "Traces       = [D0, D1, D2, D3, D4, D5, D6, D7]" in description


@pytest.mark.parametrize("path", _MALFORMED_5074)
def test_malformed_5074_concatenated_exports_are_rejected(path: Path):
    """Broken concatenated MSO5074 exports should fail with a clear error."""
    with pytest.raises(ValueError, match="Unsupported malformed MSO5074 concatenated RG01 export"):
        RigolWFM.mso5000.from_file(str(path))


def _block_5074(samples: bytes, display_range: float = 1e-3, label: bytes = b"") -> bytes:
    """Return one block of a concatenated export, with only the fields that the scope fills in."""
    header = bytearray(168)
    header[:4] = b"RG01"
    struct.pack_into("<I", header, 12, 144)
    struct.pack_into("<f", header, 12 + 20, display_range)
    struct.pack_into("<d", header, 12 + 40, 5e-4)
    struct.pack_into("<24s16s", header, 12 + 88, b"MSO5074:SERIAL", label)
    return bytes(header) + samples


def _read_5074(path: Path, data: bytes):
    """Write and parse a concatenated export."""
    path.write_bytes(data)
    with pytest.warns(UserWarning, match="approximate"):
        return RigolWFM.mso5074.from_file(str(path)).header


def test_mso5074_adapter_reads_concatenated_blocks(tmp_path: Path):
    """The number of samples comes from the size of each block."""
    blocks = [_block_5074(bytes([127, 152, 102, 127])), _block_5074(b""), _block_5074(bytes(4), label=b"CLOCK")]
    header = _read_5074(tmp_path / "a.bin", b"".join(blocks))
    assert [ch.enabled for ch in header.ch] == [True, False, True, False]
    assert [ch.name for ch in header.ch] == ["CH1", "CH2", "CLOCK", "CH4"]
    np.testing.assert_allclose(header.channel_data[0], [0, 1, -1, 0])
    np.testing.assert_allclose(header.channel_data[2], [-127 / 25] * 4)
    assert (header.model, header.n_waveforms, header.n_pts) == ("MSO5074", 3, 4)
    assert header.x_increment == pytest.approx(2.5e-4)
    assert header.x_origin == pytest.approx(5e-4)


def test_mso5074_adapter_without_a_time_range(tmp_path: Path):
    """A capture without timing gets a very short one."""
    assert _read_5074(tmp_path / "a.bin", _block_5074(bytes(4), 0.0)).x_increment == pytest.approx(2.5e-10)


@pytest.mark.parametrize("path", _MALFORMED_5074)
def test_mso5074_adapter_reads_the_samples(path: Path):
    """Every channel of the sample files has the same number of points."""
    with pytest.warns(UserWarning, match="approximate"):
        header = RigolWFM.mso5074.from_file(str(path)).header
    traces = [data for data in header.channel_data if data is not None]
    assert header.model == "MSO5074"
    assert len(traces) == min(header.n_waveforms, 4) > 0
    assert {len(data) for data in traces} == {header.n_pts}


def test_mso5074_adapter_rejects_other_files(tmp_path: Path):
    """Other files and other versions are rejected."""
    path = tmp_path / "a.bin"
    path.write_bytes(b"AG10")
    with pytest.raises(ValueError, match="Not a Rigol binary file"):
        RigolWFM.mso5074.from_file(str(path))
    with pytest.raises(ValueError, match="No RG01 blocks"):
        _read_5074(path, b"RG03" + bytes(200))
