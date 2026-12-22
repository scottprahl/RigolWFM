"""Tests for Tektronix ISF parsing and metadata normalization."""

from pathlib import Path

import numpy as np
import pytest

import RigolWFM.isf
import RigolWFM.wfm


def _build_isf(
    *,
    samples: list[int],
    byt_or: str = "MSB",
    xincr: float = 2.5e-9,
    xzero: float = -5.0e-9,
    pt_off: float = 2.0,
    ymult: float = 0.02,
    yoff: float = 5.0,
    yzero: float = 0.25,
    wfid: str = "Ch1, DC coupling, 1.0V/div",
) -> bytes:
    """Build a minimal Tektronix ISF file."""
    dtype = np.dtype(">i2" if byt_or == "MSB" else "<i2")
    curve = np.asarray(samples, dtype=dtype).tobytes()

    header = (
        f":WFMP:BYT_N 2;BIT_N 16;BN_F RI;BYT_O {byt_or};"
        f'WFI "{wfid}";NR_P {len(samples)};PT_F Y;XIN {xincr};'
        f"XZE {xzero};PT_O {pt_off};YMU {ymult};YOF {yoff};"
        f"YZE {yzero};:CURV "
    ).encode("ascii")
    count = str(len(curve)).encode("ascii")
    return header + b"#" + str(len(count)).encode("ascii") + count + curve


def test_isf_generic_header_name_and_scaling(tmp_path: Path):
    """WFID should be preserved as a trace label, not reported as the scope model."""
    samples = [-10, 0, 10, 20]
    payload = _build_isf(samples=samples)
    path = tmp_path / "synthetic.isf"
    path.write_bytes(payload)

    obj = RigolWFM.isf.from_file(str(path))
    expected_volts = 0.25 + 0.02 * (np.asarray(samples, dtype=np.float64) - 5.0)

    assert obj.header.model == "Tektronix"
    assert obj.header.trace_label.startswith("Ch1")
    np.testing.assert_allclose(obj.header.channel_data[0], expected_volts)

    waveform = RigolWFM.wfm.Wfm.from_file(str(path), "ISF", "1")
    expected_times = -5.0e-9 + (np.arange(len(samples), dtype=np.float64) - 2.0) * 2.5e-9

    assert waveform.parser_name == "tek_isf"
    assert waveform.header_name == "Tektronix"
    np.testing.assert_allclose(waveform.channels[0].volts, expected_volts)
    np.testing.assert_allclose(waveform.channels[0].times, expected_times)


def test_isf_autodetect(tmp_path: Path):
    """detect_model() should still recognize ISF files after metadata cleanup."""
    path = tmp_path / "auto.isf"
    path.write_bytes(_build_isf(samples=[-1, 0, 1]))

    assert RigolWFM.wfm.detect_model(str(path)) == "ISF"


def _load(path: Path, payload: bytes):
    """Write and parse an ISF file, and return its normalized header."""
    path.write_bytes(payload)
    return RigolWFM.isf.from_file(str(path)).header


@pytest.mark.parametrize("last", [0x0A, 0x0D, 0x0D0A, 0x0A0A])
@pytest.mark.parametrize("ending", [b"", b"\n", b"\r\n"])
def test_isf_last_sample_may_look_like_a_newline(tmp_path: Path, last: int, ending: bytes):
    """Only what follows the declared number of bytes is dropped."""
    header = _load(tmp_path / "a.isf", _build_isf(samples=[1, 2, last]) + ending)
    np.testing.assert_allclose(header.channel_data[0], 0.25 + 0.02 * (np.array([1, 2, last]) - 5.0), rtol=1e-6)


def test_isf_without_a_byte_count(tmp_path: Path):
    """An indefinite-length block ends after NR_PT samples, or else at the newline."""
    head, _, tail = _build_isf(samples=[1, 2, 10]).partition(b"#")
    payload = head + b"#0" + tail[2:] + b"\n"
    assert _load(tmp_path / "a.isf", payload).n_pts == 3
    header = _load(tmp_path / "b.isf", payload.replace(b"NR_P 3;", b"").replace(b"\x00\x0a\n", b"\x00\x07\n"))
    assert header.n_pts == 3


def test_isf_envelope(tmp_path: Path):
    """An envelope is shown as the average of each minimum and maximum."""
    payload = _build_isf(samples=[0, 10, 20, 40]).replace(b"PT_F Y", b"PT_F ENV")
    header = _load(tmp_path / "a.isf", payload)
    np.testing.assert_allclose(header.channel_data[0], 0.25 + 0.02 * (np.array([5, 30]) - 5.0))
    assert header.x_origin == pytest.approx(-5.0e-9 - 2 * 2.5e-9)
    assert header.x_increment == pytest.approx(5.0e-9)


def test_isf_bytes(tmp_path: Path):
    """One-byte samples are signed."""
    payload = _build_isf(samples=[0x01FF]).replace(b"BYT_N 2", b"BYT_N 1").replace(b"NR_P 1", b"NR_P 2")
    header = _load(tmp_path / "a.isf", payload)
    np.testing.assert_allclose(header.channel_data[0], 0.25 + 0.02 * (np.array([1, -1]) - 5.0))
    np.testing.assert_array_equal(header.raw_data[0], [1, 255])


def test_isf_fewer_points_than_samples(tmp_path: Path):
    """NR_PT limits the number of samples."""
    assert _load(tmp_path / "a.isf", _build_isf(samples=[1, 2, 3]).replace(b"NR_P 3", b"NR_P 2")).n_pts == 2


@pytest.mark.parametrize(
    "old, new, expected",
    [
        (b"YMU 0.02", b"YMU 0.02", 0.64),
        (b"YMU 0.02", b"VSCALE -0.5;YMU 0.02", 0.5),
        (b"YMU 0.02", b"YMU 0.0", 1.0),
    ],
)
def test_isf_volts_per_division(tmp_path: Path, old: bytes, new: bytes, expected: float):
    """Volts per division are recorded, or estimated from the scale."""
    header = _load(tmp_path / "a.isf", _build_isf(samples=[1, 2]).replace(old, new))
    assert header.ch[0].volt_per_division == pytest.approx(expected)


def test_isf_unreadable_header_values(tmp_path: Path):
    """Values that are missing or are not numbers get defaults."""
    payload = _build_isf(samples=[1, 2]).replace(b"NR_P 2", b"NR_P many; ;ALONE").replace(b"XIN 2.5e-09", b"XIN fast")
    header = _load(tmp_path / "a.isf", payload.replace(b"BYT_N 2;", b""))
    assert header.n_pts == 2
    assert header.x_increment == 1e-6


def test_isf_errors(tmp_path: Path):
    """Files that are missing or are not ISF files are reported."""
    with pytest.raises(ValueError, match="Cannot open"):
        RigolWFM.isf.from_file(str(tmp_path / "missing.isf"))
    with pytest.raises(ValueError, match="Could not parse"):
        _load(tmp_path / "a.isf", b"no block here")
