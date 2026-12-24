"""Tests of model detection and of the methods of `Wfm`."""

import gc
import io
import struct
import warnings
import wave
from pathlib import Path
from types import SimpleNamespace

import matplotlib
import matplotlib.pyplot as plt
import numpy as np
import pytest
import requests

import RigolWFM.mso5000
import RigolWFM.rigol
import RigolWFM.tek
from RigolWFM import wfm
from RigolWFM.wfm import Wfm

matplotlib.use("Agg")

_FILES = Path(__file__).resolve().parent / "files"
_DS1102E = str(_FILES / "wfm" / "DS1102E-A.wfm")
_LOGIC = str(_FILES / "bin" / "MSO5074-C.bin")


# ---------------------------------------------------------------------------
# Detection and names
# ---------------------------------------------------------------------------


def _rg01(frame: bytes, header_size: int = 128) -> bytes:
    """Return the start of an RG01 file."""
    return (b"RG01" + bytes(8) + struct.pack("<I", header_size)).ljust(100, b"\0") + frame.ljust(24, b"\0")


def _a5a5(points: int, ch1: int, ch2: int) -> bytes:
    """Return the start of a DS1000C, D, or E file."""
    header = bytearray(256)
    header[:4] = b"\xa5\xa5\0\0"
    struct.pack_into("<I", header, 28, points)
    header[49], header[73] = ch1, ch2
    return bytes(header)


@pytest.mark.parametrize(
    "header, size, expected",
    [
        (_rg01(b"MSO8204:X"), 999, "8"),
        (_rg01(b"DS8104:X"), 999, "8"),
        (_rg01(b"MSO7034:X"), 999, "7"),
        (_rg01(b"\xff\xff"), 999, "7"),
        (_rg01(b"", 140), 999, "5"),
        (b"RG01", 4, "5"),
        (b"\xa5\xa5\x38\0MSO4054\0", 999, "4"),
        (b"\xa5\xa5\x38\0DS6104\0", 999, "6"),
        (b"\xa5\xa5\x38\0DS2202\0", 999, "2"),
        (b"\xa5\xa5\x38\0\xff\xff", 999, "2"),
        (_a5a5(100, 1, 1), 256 + 200, "C"),
        (_a5a5(100, 1, 0), 272 + 100, "C"),
        (_a5a5(100, 0, 1), 276 + 100, "E"),
        (_a5a5(100, 1, 0), 9999, "E"),
        (_a5a5(0, 0, 0), 9999, "E"),
        (b"\xa5\xa5\0\0", 4, "E"),
        (b"\x0f\x0f:WFM#003", 999, "Tek"),
        (b":LLWFM#3", 999, "Tek"),
        (b"$PublicInfo", 999, "yokogawa_wvf"),
    ],
)
def test_detect_model_from_header(header, size, expected):
    """The first bytes and the size identify the format."""
    assert wfm._detect_model_from_header(header, size, "a.wfm") == expected


@pytest.mark.parametrize(
    "header, message",
    [(b"RG", "too short"), (b"AGXX rest", "Unrecognised file signature"), (b"AG99 rest", "Unrecognised")],
)
def test_detect_model_errors(header, message):
    """Unknown formats are reported."""
    with pytest.raises(wfm.Parse_WFM_Error, match=message):
        wfm._detect_model_from_header(header, len(header))


@pytest.mark.parametrize(
    "model, header, suffix",
    [
        ("keysight", b"", ".bin"),
        ("Siglent", b"", ".bin"),
        ("SiglentOld", b"", ".bin"),
        ("R&S", b"", ".bin"),
        ("LeCroy", b"", ".trc"),
        ("ISF", b"", ".isf"),
        ("Tek", b"", ".wfm"),
        ("yoko", b"", ".wfm"),
        ("DHO", b"RG03", ".bin"),
        ("DHO", b"\x02\0\0\0", ".wfm"),
        ("5", b"", ".bin"),
        ("5074", b"", ".bin"),
        ("7", b"", ".bin"),
        ("8", b"", ".bin"),
        ("E", b"", ".wfm"),
    ],
)
def test_download_suffix(model, header, suffix):
    """Downloads without a file name get a suffix that fits the format."""
    assert wfm._default_download_suffix(model, header) == suffix


@pytest.mark.parametrize("url", ["http://a/b.Wfm.bin", "http://a/b.txt"])
def test_companion_url_needs_a_metadata_file(url):
    """The name of the second file is made from the name of the first."""
    with pytest.raises(wfm.Parse_WFM_Error, match="companion payload URL"):
        wfm._rohde_schwarz_payload_url(url)


def test_firmware_version_sources():
    """The firmware version is in one of two places."""
    firmware = SimpleNamespace(firmware_version="1.2")
    assert wfm._best_firmware_version(SimpleNamespace(preheader=firmware)) == "1.2"
    assert wfm._best_firmware_version(SimpleNamespace(header=firmware)) == "1.2"
    assert wfm._best_firmware_version(object()) == ""


def test_scope_names():
    """The families are listed, and their letters are compared."""
    text = wfm.valid_scope_list()
    assert "DS1000E" in text
    assert "yokogawa_wvf" in text
    assert wfm._scope_family("MSO5074 (x)") == "MSO"
    assert wfm._scope_family("") == ""


def test_dho_from_file():
    """The old name still works."""
    assert wfm.dho_from_file(str(_FILES / "bin" / "DHO824-ch1.bin")).header.cookie == "RG"


# ---------------------------------------------------------------------------
# Export helpers
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "name, used, expected",
    [
        ("CH 1", set(), "CH_1"),
        ("***", set(), "signal"),
        ("1st", set(), "signal_1st"),
        ("time", set(), "time_channel"),
        ("D0", {"D0", "D0_1"}, "D0_2"),
    ],
)
def test_export_names(name, used, expected):
    """Names are valid variables and are used once."""
    assert wfm._sanitize_export_name(name, used) == expected


@pytest.mark.parametrize("values, shape", [(3.0, (1, 1)), ([1.0, 2.0], (2, 1)), ([[1.0, 2.0, 3.0]], (1, 3))])
def test_mat_shapes(values, shape):
    """Scalars and vectors are stored as matrices."""
    matrix = wfm._mat_v5_numeric_matrix("abc", np.array(values))
    # tag, flags element, then the tag of the dimensions
    assert struct.unpack_from("<2i", matrix, 8 + 16 + 8) == shape
    assert matrix.endswith(np.array(values).astype("<f8").tobytes(order="F"))


@pytest.mark.parametrize("name, values, message", [("a", np.zeros((1, 1, 1)), "3 dims"), ("", np.zeros(1), "empty")])
def test_mat_errors(name, values, message):
    """MATLAB variables need a name and at most two dimensions."""
    with pytest.raises(ValueError, match=message):
        wfm._mat_v5_numeric_matrix(name, values)


# ---------------------------------------------------------------------------
# Opening files
# ---------------------------------------------------------------------------


def test_from_file_errors(tmp_path):
    """Missing files, unknown models, and missing frames are reported."""
    with pytest.raises(wfm.Read_WFM_Error):
        Wfm.from_file(str(tmp_path / "missing.wfm"))
    with pytest.raises(wfm.Unknown_Scope_Error, match="Unknown oscilloscope type: 'TOASTER'"):
        Wfm.from_file(_DS1102E, "toaster")
    with pytest.raises(wfm.Parse_WFM_Error, match="single frame"):
        Wfm.from_file(_DS1102E, "E", frame=2)


def test_model_mismatch_is_reported(capsys):
    """A model that does not match the file gets a warning."""
    Wfm.from_file(str(_FILES / "bin" / "MSO5000-A.bin"), "MSO5000")
    assert "Warning" not in capsys.readouterr().err
    Wfm.from_file(str(_FILES / "bin" / "DHO1074.bin"), "DHO1074")
    assert "Warning" not in capsys.readouterr().err


def test_model_mismatch_warning(monkeypatch, capsys):
    """The warning names both models."""
    parsed = RigolWFM.mso5000.from_file(_LOGIC)
    monkeypatch.setattr(RigolWFM.rigol, "parse_file", lambda _model, _name: (parsed, "MSO5074", "", {}))
    Wfm.from_file(_LOGIC, "DHO800")
    assert "file reports model 'MSO5074' but scope type 'DHO800' was specified" in capsys.readouterr().err


@pytest.mark.parametrize("version, firmware", [("2.0", "2.0"), ("", "unknown")])
def test_capture_without_channels(monkeypatch, capsys, version, firmware):
    """A capture without any traces opens, with a message."""
    parsed = RigolWFM.mso5000.Mso5000Waveform()
    parsed.header.version = version
    monkeypatch.setattr(RigolWFM.rigol, "parse_file", lambda _model, _name: (parsed, "MSO5000", "", {}))
    waveform = Wfm.from_file(_LOGIC, "5")
    assert "No channels in the waveform" in capsys.readouterr().err
    assert waveform.firmware == firmware
    assert waveform.csv() == waveform.sigrokcsv() == waveform.pwl() == ""
    with pytest.raises(ValueError, match="NPZ"):
        waveform.npz(io.BytesIO())
    with pytest.raises(ValueError, match="MAT"):
        waveform.mat(io.BytesIO())
    waveform.trim(1.0)
    assert waveform.best_scaling()[0] == 1


@pytest.mark.parametrize("parser", ["bin5000", "tek_wfm"])
def test_logic_without_timing(monkeypatch, parser):
    """Logic traces without a time axis are numbered from zero."""
    parsed = RigolWFM.mso5000.Mso5000Waveform() if parser == "bin5000" else RigolWFM.tek.TekWaveform()
    parsed.logic_channels = {"D0": np.array([0, 1, 1], dtype=np.uint8)}
    monkeypatch.setattr(RigolWFM.rigol, "parse_file", lambda _model, _name: (parsed, "SCOPE", "", {}))
    waveform = Wfm.from_file(_LOGIC, "5")
    assert waveform.parser_name == parser
    assert waveform.logic_times is None
    text = waveform.describe()
    assert "Points       =        3" in text
    assert "Delta" not in text
    times, series = waveform._csv_series()
    np.testing.assert_array_equal(times, [0, 1, 2])
    assert series[0][:2] == ("D0", "digital")
    waveform.logic_seconds_per_point = 1e-6
    assert waveform.best_scaling()[:2] == (1e6, "µ")


def _reply(content: bytes) -> SimpleNamespace:
    """Return a stand-in for the answer of a web server."""
    return SimpleNamespace(content=content, raise_for_status=lambda: None)


def test_from_url_without_a_file_name(monkeypatch):
    """A download without a name still gets one."""
    monkeypatch.setattr(requests, "get", lambda *_args, **_kwargs: _reply(Path(_DS1102E).read_bytes()))
    waveform = Wfm.from_url("https://example.com/")
    assert waveform.basename == "downloaded_waveform.wfm"
    assert waveform.original_name == "https://example.com/"
    assert Wfm.from_url("https://example.com/capture", "E").basename == "capture"


@pytest.mark.parametrize(
    "name",
    [
        "wfm/DS1204B-A.wfm",
        "wfm/DS1202CA-A.wfm",
        "wfm/DS1102E-A.wfm",
        "wfm/DS1054Z-A.wfm",
        "wfm/DS2072A-1.wfm",
        "wfm/DS4022-A.wfm",
        "bin/MSO5000-A.bin",
        "bin/DHO1074.bin",
        "bin/agilent_1.bin",
        "bin/SDS814X-4v5-dc.bin",
        "rs/rs_rtp_01.bin",
    ],
)
def test_files_are_closed(name):
    """A file that is still open cannot be deleted on Windows, so `from_url` would fail."""
    gc.collect()
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        Wfm.from_file(str(_FILES / name))
        gc.collect()
    assert not [str(warning.message) for warning in caught if warning.category is ResourceWarning]


@pytest.mark.parametrize("name", ["10:20:30.wfm", "10%3A20%3A30.wfm"])
def test_from_url_with_a_name_that_windows_does_not_allow(monkeypatch, name):
    """The temporary copy has a name that every system allows."""
    monkeypatch.setattr(requests, "get", lambda *_args, **_kwargs: _reply(Path(_DS1102E).read_bytes()))
    waveform = Wfm.from_url(f"https://example.com/{name}")
    assert waveform.basename == "10:20:30.wfm"
    assert Path(waveform.file_name).name == "10_20_30.wfm"


def test_from_url_errors(monkeypatch):
    """Bad addresses, failed downloads, and damaged files are reported."""
    with pytest.raises(wfm.Invalid_URL):
        Wfm.from_url("ftp://example.com/a.wfm")

    def refuse(*_args, **_kwargs):
        raise requests.exceptions.ConnectionError("refused")

    monkeypatch.setattr(requests, "get", refuse)
    with pytest.raises(wfm.Read_WFM_Error, match="Failed to download"):
        Wfm.from_url("https://example.com/a.wfm")
    monkeypatch.setattr(requests, "get", lambda *_args, **_kwargs: _reply(bytes(100)))
    with pytest.raises(wfm.Unknown_Scope_Error):
        Wfm.from_url("https://example.com/a.wfm", "toaster")
    with pytest.raises(wfm.Parse_WFM_Error):
        Wfm.from_url("https://example.com/a.wfm", "E")


# ---------------------------------------------------------------------------
# Descriptions, plots, and sound
# ---------------------------------------------------------------------------


def test_describe_derives_the_level_of_the_trigger_source():
    """The level is found only for the channel that triggered."""
    waveform = Wfm.from_file(_DS1102E, "E")
    waveform.trigger_info = {"source": "CH2"}
    assert "Derived Level" not in waveform.describe().replace("Derived Level     =", "")
    waveform.trigger_info = {"source": "EXT"}
    assert "Derived Level" not in waveform.describe()
    waveform.trigger_info = {}
    assert "Derived Level (CH1)" in waveform.describe()


def test_describe_frames_and_iq():
    """FastFrame and IQ captures have their own sections."""
    waveform = Wfm.from_file(_DS1102E, "E")
    waveform.frame_count, waveform.frame_index, waveform.frame_trigger_offset = 10, 3, 2.5e-3
    waveform.iq_info = {"IQ_span": 1e6, "IQ_fftLength": 1024.0, "IQ_windowType": "Hann"}
    text = waveform.describe()
    assert "Frames       =       10" in text
    assert "Since frame 0=    2.500 ms" in text
    assert "Span         = 1.000 MHz" in text
    assert "FFT Length   = 1024" in text
    assert "Window       = Hann" in text


def test_plot_analog():
    """Each channel is a line, with scaled axes."""
    waveform = Wfm.from_file(_DS1102E, "E")
    figure = waveform.plot()
    axes = figure.axes[0]
    assert [line.get_label() for line in axes.lines] == [ch.name for ch in waveform.channels]
    h_scale, h_prefix, v_scale, v_prefix = waveform.best_scaling()
    np.testing.assert_allclose(axes.lines[0].get_xdata(), waveform.channels[0].times * h_scale)
    np.testing.assert_allclose(axes.lines[0].get_ydata(), waveform.channels[0].volts * v_scale)
    assert axes.get_xlabel() == f"Time ({h_prefix}s)"
    assert axes.get_ylabel() == f"Voltage ({v_prefix}V)"
    plt.close(figure)


def test_plot_logic():
    """The lines of a logic capture are stacked."""
    waveform = Wfm(_LOGIC)
    waveform.logic_times = np.arange(3) * 1e-3
    waveform.logic_channels = {f"D{n}": np.array([0, 1, 0], dtype=np.uint8) for n in range(9)}
    figure = waveform.plot()
    axes = figure.axes[0]
    assert axes.get_ylabel() == "Logic"
    assert [label.get_text() for label in axes.get_yticklabels()] == list(waveform.logic_channels)
    np.testing.assert_allclose(axes.lines[8].get_ydata(), [8, 8.8, 8])
    plt.close(figure)


def test_plot_nothing():
    """A capture without traces gives empty axes."""
    figure = Wfm("empty").plot()
    assert not figure.axes[0].lines
    assert figure.axes[0].get_legend() is None
    plt.close(figure)


def _sound_source(seconds_per_point: float = 1e-3) -> Wfm:
    """Return a waveform with two channels of three samples."""
    waveform = Wfm("synthetic")
    for number, volts in ((1, [-1.0, 0.0, 1.0]), (2, [0.0, 4.0, 80.0])):
        channel = SimpleNamespace(
            channel_number=number,
            enabled_and_selected=True,
            volts=np.array(volts),
            volt_per_division=1.0 if number == 1 else 0.0,
            seconds_per_point=seconds_per_point,
        )
        waveform.channels.append(channel)  # type: ignore[arg-type]
    return waveform


def _read_wav(buffer: io.BytesIO) -> tuple[int, int, list[int]]:
    """Return the number of channels, the sample rate, and the samples."""
    buffer.seek(0)
    with wave.open(buffer) as sound:
        frames = sound.readframes(sound.getnframes())
        return sound.getnchannels(), sound.getframerate(), np.frombuffer(frames, "<i2").tolist()


def test_wav_scaling():
    """`auto` uses the whole range, and `scope` uses eight divisions."""
    buffer = io.BytesIO()
    _sound_source().wav(buffer)
    assert _read_wav(buffer) == (1, 1000, [-32767, 0, 32767])
    buffer = io.BytesIO()
    _sound_source().wav(buffer, scale="scope")
    assert _read_wav(buffer) == (1, 1000, [-8191, 0, 8191])


def test_wav_stereo():
    """The samples of two channels alternate, and large voltages are clipped."""
    buffer = io.BytesIO()
    _sound_source().wav(buffer, channel=[1, 2], scale="scope")
    assert _read_wav(buffer) == (2, 1000, [-8191, 0, 0, 32767, 8191, 32767])


def test_wav_of_a_slow_capture():
    """The sample rate is a whole number and cannot be zero."""
    buffer = io.BytesIO()
    _sound_source(seconds_per_point=5.0).wav(buffer)
    assert _read_wav(buffer)[1] == 1


def test_wav_errors():
    """At most two existing channels can be saved."""
    with pytest.raises(ValueError, match="at most 2"):
        _sound_source().wav(io.BytesIO(), channel=[1, 2, 3])
    with pytest.raises(ValueError, match="Channel 4 is not available"):
        _sound_source().wav(io.BytesIO(), channel=4)


def test_channel_without_samples_is_skipped():
    """The trigger level and the trimming use the channels that have samples."""
    waveform = Wfm.from_file(str(_FILES / "bin" / "DHO1074.bin"))
    first, second = waveform.channels[:2]
    first.volts = first.times = None
    first.enabled_and_selected = False
    points = len(second.times)
    waveform.trim(points / 2 * second.seconds_per_point)
    assert len(second.times) == pytest.approx(points / 2, abs=2)
    waveform.trigger_info = {}
    text = waveform.describe()
    assert "Derived Level (CH1)" not in text
    assert "Derived Level (CH2)" in text
