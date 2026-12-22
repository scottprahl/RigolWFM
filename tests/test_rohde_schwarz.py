"""Tests for Rohde & Schwarz waveform parsing."""

from pathlib import Path
import shutil
import struct
import xml.etree.ElementTree as ET

import numpy as np
import pytest

import RigolWFM.rohde_schwarz
import RigolWFM.rohde_schwarz_rtp_wfm_bin
import RigolWFM.wfm

_ROOT = Path(__file__).resolve().parents[1]
_RTP_DIR = _ROOT / "tests" / "files" / "rs"


def _rtp_path(name: str) -> Path:
    """Return the absolute path to a checked-in R&S RTP fixture."""
    return _RTP_DIR / name


def _load_waveform_csv(path: Path) -> np.ndarray:
    """Load a vendor waveform CSV into a consistently 2-D float array."""
    data = np.loadtxt(path, delimiter=",", dtype=np.float64)
    if data.ndim == 1:
        data = data[:, np.newaxis]
    return data


def test_rohde_schwarz_rtp_low_level_header():
    """The low-level RTP payload parser should expose the 8-byte file header."""
    path = _rtp_path("rs_rtp_01.Wfm.bin")

    raw = RigolWFM.rohde_schwarz_rtp_wfm_bin.RohdeSchwarzRtpWfmBin.from_file(str(path))

    assert raw.format_code == RigolWFM.rohde_schwarz_rtp_wfm_bin.RohdeSchwarzRtpWfmBin.FormatCodeEnum.float32
    assert raw.record_length == 4070
    assert raw.payload_size == path.stat().st_size - 8


@pytest.mark.parametrize(
    "metadata_name, csv_name, expected_channels, has_time_column",
    [
        ("rs_rtp_01.bin", "rs_rtp_01.Wfm.csv", [1], False),
        ("rs_rtp_02.bin", "rs_rtp_02.Wfm.csv", [1, 2], False),
        ("rs_rtp_03.bin", "rs_rtp_01.Wfm.csv", [1], False),
        ("rs_rtp_04.bin", "rs_rtp_04.Wfm.csv", [1], True),
        ("rs_rtp_05.bin", "rs_rtp_05.Wfm.csv", [1, 2], True),
    ],
)
def test_rohde_schwarz_normalized_parser_matches_vendor_csv(
    metadata_name: str,
    csv_name: str,
    expected_channels: list[int],
    has_time_column: bool,
):
    """Normalized R&S RTP parsing should agree with the checked-in vendor CSVs."""
    metadata_path = _rtp_path(metadata_name)
    csv_path = _rtp_path(csv_name)

    obj = RigolWFM.rohde_schwarz.from_file(str(metadata_path))
    csv = _load_waveform_csv(csv_path)

    enabled = [idx + 1 for idx, ch in enumerate(obj.header.ch) if ch.enabled]
    assert enabled == expected_channels
    assert obj.header.n_pts == csv.shape[0]

    if has_time_column:
        times = obj.header.x_origin + np.arange(obj.header.n_pts, dtype=np.float64) * obj.header.x_increment
        np.testing.assert_allclose(times, csv[:, 0], rtol=0.0, atol=1e-18)
        csv_channels = csv[:, 1:]
    else:
        csv_channels = csv

    for csv_idx, channel_number in enumerate(expected_channels):
        channel_data = obj.header.channel_data[channel_number - 1]
        assert channel_data is not None
        np.testing.assert_allclose(channel_data, csv_channels[:, csv_idx], rtol=0.0, atol=5e-6)


def test_rohde_schwarz_autodetect_and_wfm_from_file():
    """`detect_model()` and `Wfm.from_file()` should route R&S RTP `.bin` files."""
    path = _rtp_path("rs_rtp_01.bin")

    assert RigolWFM.wfm.detect_model(str(path)) == "RohdeSchwarz"

    waveform = RigolWFM.wfm.Wfm.from_file(str(path))
    assert waveform.parser_name == "rohde_schwarz_bin"
    assert waveform.header_name == "Rohde & Schwarz"
    assert [channel.channel_number for channel in waveform.channels if channel.enabled] == [1]
    assert waveform.channels[0].times is not None
    assert waveform.channels[0].times[0] == pytest.approx(-0.0025)


def test_rohde_schwarz_normalized_parser_rejects_multi_acquisition_history():
    """The normalized parser should fail loudly on history / segmented captures."""
    path = _rtp_path("rs_rtp_history_01.bin")

    with pytest.raises(ValueError, match="multi-acquisition / history"):
        RigolWFM.rohde_schwarz.from_file(str(path))


def _changed(tmp_path: Path, name: str, changes: dict, payload: bytes | None = None) -> str:
    """Copy a capture with some attributes changed; a value of None removes the attribute or tag."""
    tree = ET.parse(_rtp_path(f"{name}.bin"))
    for (tag, attribute), value in changes.items():
        for parent in tree.getroot().iter():
            for element in list(parent):
                if element.get("Name") != tag:
                    continue
                if attribute is None:
                    parent.remove(element)
                elif value is None:
                    element.attrib.pop(attribute, None)
                else:
                    element.set(attribute, value)
    path = tmp_path / "a.bin"
    tree.write(path, xml_declaration=True)
    if payload is None:
        shutil.copy(_rtp_path(f"{name}.Wfm.bin"), tmp_path / "a.Wfm.bin")
    else:
        (tmp_path / "a.Wfm.bin").write_bytes(payload)
    return str(path)


def _small(signal_format: str, points: int = 4) -> dict:
    """Return the changes that describe a capture with a few points."""
    return {
        ("SignalFormat", "Value"): f"eRS_SIGNAL_FORMAT_{signal_format}",
        ("RecordLength", "Value"): str(points),
        ("SignalHardwareRecordLength", "Value"): str(points),
        ("LeadingSettlingSamples", "Value"): "0",
        ("NofQuantisationLevels", "Value"): "250",
        ("XStart", "Value"): "0",
        ("XStop", "Value"): "4e-6",
    }


@pytest.mark.parametrize("name, channels", [("rs_rtp_01", 1), ("rs_rtp_02", 2)])
@pytest.mark.parametrize("signal_format, code, letter", [("INT8BIT", 0, "b"), ("INT16BIT", 1, "h")])
def test_rohde_schwarz_integer_samples(tmp_path, name, channels, signal_format, code, letter):
    """Integer codes are scaled by the settings of their own channel."""
    changes = _small(signal_format) | {
        ("VerticalScale", "Value"): "0.5",
        ("VerticalPosition", "Value"): "1",
        ("VerticalOffset", "Value"): "0.25",
    }
    for index, scale in enumerate(("0.5", "1.0")):
        changes[("MultiChannelVerticalScale", f"I_{index}")] = scale
        changes[("MultiChannelVerticalPosition", f"I_{index}")] = "1"
        changes[("MultiChannelVerticalOffset", f"I_{index}")] = "0.25"
    codes = np.array([[0, 0], [100, 50], [-100, -50], [25, 25]])[:, :channels]
    payload = struct.pack(f"<II{codes.size}{letter}", code, 4, *codes.flatten().tolist())
    header = RigolWFM.rohde_schwarz.from_file(_changed(tmp_path, name, changes, payload)).header
    assert header.x_increment == pytest.approx(1e-6)
    for index, scale in list(enumerate((0.5, 1.0)))[:channels]:
        expected = codes[:, index] * 10 * scale / 250 + 0.25 - 1 * scale
        np.testing.assert_allclose(header.channel_data[index], expected, rtol=1e-5)


def test_rohde_schwarz_single_point(tmp_path):
    """The time step of a single point comes from the time range."""
    payload = struct.pack("<IIdf", 6, 1, 1e-6, 0.5)
    path = _changed(tmp_path, "rs_rtp_04", _small("XYDOUBLEFLOAT", 1), payload)
    header = RigolWFM.rohde_schwarz.from_file(path).header
    assert (header.x_origin, header.x_increment) == pytest.approx((1e-6, 4e-6))


def test_rohde_schwarz_other_sources(tmp_path):
    """A source that is not a channel uses the first one, and is skipped in a list."""
    path = _changed(tmp_path, "rs_rtp_01", {("Source", "Value"): "eRS_SIGNAL_SOURCE_MATH"})
    assert RigolWFM.rohde_schwarz.from_file(path).header.ch[0].name == "MATH"
    tags = {
        "MultiChannelExport": {"Value": "eRS_ONOFF_ON"},
        "MultiChannelExportState": {"I_0": "eRS_ONOFF_ON", "I_1": "eRS_ONOFF_ON"},
        "MultiChannelSource": {"I_0": "eRS_SIGNAL_SOURCE_NONE", "I_1": "C2W1"},
    }
    assert RigolWFM.rohde_schwarz._active_sources(tags) == [("C2W1", 1, "I_1")]


_SHORT = struct.pack("<II", 4, 4) + bytes(8)


@pytest.mark.parametrize(
    "name, changes, payload, message",
    [
        ("rs_rtp_01", {("TraceType", None): None}, None, "missing required tag 'TraceType'"),
        ("rs_rtp_01", {("TraceType", "Value"): None}, None, "missing a Value"),
        ("rs_rtp_01", {("TraceType", "Value"): "eRS_TRACE_TYPE_ENVELOPE"}, None, "Unsupported .* TraceType"),
        ("rs_rtp_01", {("RecordLength", "Value"): "many"}, None, "not an integer"),
        ("rs_rtp_01", {("XStart", "Value"): "early"}, None, "not numeric"),
        ("rs_rtp_01", {("SignalFormat", "Value"): "eRS_OTHER"}, None, "Unsupported .* SignalFormat"),
        ("rs_rtp_01", {("SignalFormat", "Value"): "eRS_SIGNAL_FORMAT_INT8BIT"}, None, "format code does not match"),
        ("rs_rtp_01", {("SignalHardwareRecordLength", "Value"): "7"}, None, "record length does not match"),
        ("rs_rtp_01", {("RecordLength", "Value"): "0"}, None, "non-positive RecordLength"),
        ("rs_rtp_01", {("LeadingSettlingSamples", "Value"): "-1"}, None, "invalid LeadingSettlingSamples"),
        ("rs_rtp_01", _small("FLOAT"), _SHORT, "float payload length"),
        ("rs_rtp_01", _small("INT8BIT"), struct.pack("<II", 0, 4), "int8 payload length"),
        ("rs_rtp_01", _small("INT16BIT"), struct.pack("<II", 1, 4), "int16 payload length"),
        ("rs_rtp_04", _small("XYDOUBLEFLOAT"), struct.pack("<II", 6, 4), "XYDOUBLEFLOAT payload length"),
        ("rs_rtp_03", {("NofQuantisationLevels", "Value"): "0"}, None, "quantisation level"),
        ("rs_rtp_02", {("MultiChannelVerticalScale", "I_1"): None}, None, "missing channel scale for I_1"),
        (
            "rs_rtp_02",
            _small("INT8BIT") | {("MultiChannelVerticalOffset", "I_1"): None},
            struct.pack("<II", 0, 4) + bytes(8),
            "scaling is missing data for I_1",
        ),
        (
            "rs_rtp_02",
            {("MultiChannelExportState", f"I_{index}"): "eRS_ONOFF_OFF" for index in range(4)},
            None,
            "does not enable any",
        ),
    ],
)
def test_rohde_schwarz_damaged_files(tmp_path, name, changes, payload, message):
    """Each problem has its own message."""
    with pytest.raises(ValueError, match=message):
        RigolWFM.rohde_schwarz.from_file(_changed(tmp_path, name, changes, payload))


def test_rohde_schwarz_missing_payload(tmp_path):
    """The samples are in a second file."""
    shutil.copy(_rtp_path("rs_rtp_01.bin"), tmp_path / "a.bin")
    with pytest.raises(ValueError, match="payload file not found"):
        RigolWFM.rohde_schwarz.from_file(str(tmp_path / "a.bin"))


@pytest.mark.parametrize("signal_format, length, message", [("FLOAT", 0, "HardwareRecordLength"), ("X", 4, "Unsupp")])
def test_rohde_schwarz_decoder_checks_its_arguments(signal_format, length, message):
    """The decoder does not depend on the checks of `from_file()`."""
    with pytest.raises(ValueError, match=message):
        RigolWFM.rohde_schwarz._decode_single_acquisition(
            b"", f"eRS_SIGNAL_FORMAT_{signal_format}", 1, length, 0, 4, [], {}
        )
