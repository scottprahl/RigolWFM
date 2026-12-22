"""Tests for Yokogawa `.hdr` + `.wvf` pairs."""

import sys

import numpy as np
import pytest

import RigolWFM.wfm
import RigolWFM.wfmconvert
from RigolWFM.yokogawa_hdr import (
    HdrInfo,
    YokogawaWvfHeader,
    _parse_vdtype,
    from_hdr_file,
    parse_hdr_text,
    wvf_byte_offset,
)
from RigolWFM.yokogawa_wdf import wdf_to_wvf

_PUBLIC = """$PublicInfo
FormatVersion    1.11
Model            DL850
Endian           {endian}
DataFormat       {layout}
GroupNumber      {groups}
TraceTotalNumber 2
DataOffset       {offset}
"""

_GROUP = """
$Group{group}
TraceNumber      2
BlockNumber      {blocks}
TraceName        CH1       CH2
BlockSize        4         4
VResolution      0.5       2.0
VOffset          1.0       -1.0
VDataType        {types}
VUnit            V         A
VPlusOverData    32767     ?
VMinusOverData   -32768    ?
VIllegalData     -32767    ?
VMaxData         32000     ?
VMinData         -32000    ?
HResolution      1.0E-03   1.0E-03
HOffset          -2.0E-03  -2.0E-03
HUnit            s         s
{dates}
"""

_SAMPLES = np.array([[1, 2, 3, 4], [10, 20, 30, 40]])


def _hdr(endian="Ltl", layout="TRACE", offset=0, groups=1, blocks=1, types="IS2       IS2", dates=""):
    """Return the text of a header file with two traces in each group."""
    text = _PUBLIC.format(endian=endian, layout=layout, offset=offset, groups=groups)
    for group in range(1, groups + 1):
        text += _GROUP.format(group=group, blocks=blocks, types=types, dates=dates)
    return text + "$PrivateInfo\nModel ignored\n"


def _write_pair(folder, text, payload, suffix=".wvf"):
    """Write a header and its samples, and return the name of the header."""
    path = folder / "capture.hdr"
    path.write_text(text, encoding="ascii")
    path.with_suffix(suffix).write_bytes(payload)
    return str(path)


def test_header_fields():
    """The columns of each line belong to the traces."""
    info = parse_hdr_text(_hdr(dates="Date 2010/01/02 2010/01/03\nTime 10:00:00 11:00:00"))
    assert (info.format_version, info.model, info.trace_total_number) == ("1.11", "DL850", 2)
    first, second = info.groups[0].traces
    assert (first.name, first.v_unit, first.h_unit) == ("CH1", "V", "s")
    assert (first.v_resolution, first.v_offset, first.h_resolution, first.h_offset) == (0.5, 1.0, 1e-3, -2e-3)
    assert (first.v_plus_over, first.v_minus_over, first.v_illegal) == (32767, -32768, -32767)
    assert (first.v_max, first.v_min) == (32000, -32000)
    assert (second.name, second.v_unit, second.v_plus_over) == ("CH2", "A", None)
    assert (first.dates, first.times) == (["2010/01/02"], ["10:00:00"])
    assert (second.dates, second.times) == (["2010/01/03"], ["11:00:00"])


def test_optional_fields():
    """Units and limits may be missing, repeated lines are ignored, and so are indented ones."""
    text = "\n".join(line for line in _hdr().splitlines() if not line.startswith(("VUnit", "VPlus")))
    trace = (
        parse_hdr_text("stray line\n" + text.replace("VOffset ", "Model XX\n  indented 1\nVOffset "))
        .groups[0]
        .traces[0]
    )
    assert (trace.v_unit, trace.v_plus_over) == ("V", None)
    twice = parse_hdr_text(_hdr().replace("Endian ", "Model            SECOND\nEndian "))
    assert twice.model == "DL850"


@pytest.mark.parametrize(
    "lines, dates, times",
    [
        ("Date1 a a\nTime1 b b\nDate2 c c\nTime2 d d", ["a", "c"], ["b", "d"]),
        ("Date a a\nTime b b", ["a", ""], ["b", ""]),
    ],
)
def test_dates_of_history_blocks(lines, dates, times):
    """Each block has its own date, unless the scope wrote only one."""
    trace = parse_hdr_text(_hdr(blocks=2, dates=lines)).groups[0].traces[0]
    assert (trace.dates, trace.times) == (dates, times)


@pytest.mark.parametrize("field", ["Model", "VDataType", "BlockSize"])
def test_missing_fields(field):
    """A required field that is missing is named in the error."""
    text = "\n".join(line for line in _hdr().splitlines() if not line.startswith(field))
    with pytest.raises(ValueError, match=field):
        parse_hdr_text(text)


@pytest.mark.parametrize(
    "code, size, dtype, is_logic",
    [
        ("IS2", 2, "i2", False),
        ("IU4", 4, "u4", False),
        ("FS4", 4, "f4", False),
        ("FU8", 8, "f8", False),
        ("B2", 2, "u2", True),
        ("B16", 16, "V16", True),
    ],
)
def test_data_types(code, size, dtype, is_logic):
    """Data types give the kind of number and its size."""
    info = _parse_vdtype(code)
    assert (info.byte_num, info.numpy_dtype, info.is_logic) == (size, dtype, is_logic)


@pytest.mark.parametrize("code, message", [(" ", "Empty"), ("I2", "Malformed"), ("X2", "Unknown")])
def test_bad_data_types(code, message):
    """Unknown data types are rejected."""
    with pytest.raises(ValueError, match=message):
        _parse_vdtype(code)


def test_byte_offsets():
    """Traces are stored one after another, or interleaved by block."""
    # group 1 has 2 traces x 3 blocks x 4 samples x 2 bytes = 48 bytes
    trace = parse_hdr_text(_hdr(groups=2, blocks=3, offset=100))
    assert wvf_byte_offset(trace, 0, 0, 2) == 100 + 16
    assert wvf_byte_offset(trace, 0, 1, 1) == 100 + 24 + 8
    assert wvf_byte_offset(trace, 1, 0, 0) == 100 + 48

    block = parse_hdr_text(_hdr(groups=2, blocks=3, offset=100, layout="BLOCK"))
    assert wvf_byte_offset(block, 0, 0, 2) == 100 + 32
    assert wvf_byte_offset(block, 0, 1, 1) == 100 + 16 + 8
    assert wvf_byte_offset(block, 1, 1, 0) == 100 + 48 + 8


@pytest.mark.parametrize("layout, message", [("TRACE", "not found"), ("BLOCK", "not found"), ("OTHER", "Unknown")])
def test_byte_offset_errors(layout, message):
    """A trace that does not exist has no offset."""
    with pytest.raises(ValueError, match=message):
        wvf_byte_offset(parse_hdr_text(_hdr(layout=layout)), 0, 5, 0)


@pytest.mark.parametrize("endian, order", [("Ltl", "<"), ("Big", ">")])
@pytest.mark.parametrize("suffix", [".wvf", ".WVF"])
def test_from_file(tmp_path, endian, order, suffix):
    """A pair opens like any other capture, with calibrated volts."""
    name = _write_pair(tmp_path, _hdr(endian=endian), _SAMPLES.astype(order + "i2").tobytes(), suffix)
    waveform = RigolWFM.wfm.Wfm.from_file(name)
    assert waveform.parser_name == "yokogawa_wvf"
    assert waveform.header_name == "DL850"
    assert [ch.channel_number for ch in waveform.channels] == [1, 2]
    np.testing.assert_allclose(waveform.channels[0].volts, [1.5, 2.0, 2.5, 3.0])
    np.testing.assert_allclose(waveform.channels[1].volts, [19, 39, 59, 79])
    np.testing.assert_allclose(waveform.channels[1].times, [-2e-3, -1e-3, 0, 1e-3], atol=1e-15)
    assert waveform.channels[0].volt_per_division == pytest.approx(0.5 * 32768 / 5)
    assert "DL850" in waveform.describe()
    assert waveform.csv().startswith("X,CH 1,CH 2,")


def test_traces_without_usable_samples(tmp_path):
    """Unknown types, 128-bit logic, and samples past the end of the file are left out."""
    name = _write_pair(tmp_path, _hdr(types="XX2       IS2"), _SAMPLES.astype("<i2").tobytes())
    assert [ch.channel_number for ch in RigolWFM.wfm.Wfm.from_file(name).channels] == [2]
    name = _write_pair(tmp_path, _hdr(types="IS2       B16"), bytes(8 + 64))
    assert [ch.channel_number for ch in RigolWFM.wfm.Wfm.from_file(name).channels] == [1]
    name = _write_pair(tmp_path, _hdr(), _SAMPLES[0].astype("<i2").tobytes())
    assert [ch.channel_number for ch in RigolWFM.wfm.Wfm.from_file(name).channels] == [1]


def test_flat_trace(tmp_path):
    """The raw codes of a constant voltage are in the middle of the range."""
    header = from_hdr_file(_write_pair(tmp_path, _hdr(), bytes(16))).header
    np.testing.assert_array_equal(header.raw_data[0], [127] * 4)
    np.testing.assert_allclose(header.channel_data[0], [1.0] * 4)


@pytest.mark.parametrize("empty_group", [False, True])
def test_header_without_traces(tmp_path, empty_group):
    """A file with no traces has no channels and default timing."""
    text = _PUBLIC.format(endian="Ltl", layout="TRACE", offset=0, groups=0)
    if empty_group:
        fields = "TraceName BlockSize VResolution VOffset VDataType HResolution HOffset".split()
        text += "\n".join(["$Group1", "TraceNumber 0", "BlockNumber 0", *fields])
    waveform = from_hdr_file(_write_pair(tmp_path, text, b""))
    assert str(waveform) == "x.yokogawa_wvf"
    assert waveform.header.points == 0
    assert waveform.header.time_scale == 1e-3
    assert not any(ch.enabled for ch in waveform.header.ch)


def test_header_defaults():
    """An instrument that is not named is called Yokogawa."""
    header = YokogawaWvfHeader(HdrInfo(), [None] * 4, [None] * 4)
    assert header.model == header.model_number == "Yokogawa"
    assert header.firmware_version == "unknown"


def test_missing_companion(tmp_path, monkeypatch, capsys):
    """The error names the missing file, not the one that was given."""
    path = tmp_path / "alone.hdr"
    path.write_text(_hdr(), encoding="ascii")
    monkeypatch.setattr(sys, "argv", ["wfmconvert", "info", str(path)])
    with pytest.raises(SystemExit):
        RigolWFM.wfmconvert.main()
    assert "Companion .wvf file not found" in capsys.readouterr().err


def test_wdf_is_not_implemented():
    """The `.WDF` format is not documented."""
    with pytest.raises(NotImplementedError, match="proprietary"):
        wdf_to_wvf("capture.WDF")
