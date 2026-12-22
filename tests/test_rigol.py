"""Tests of trigger descriptions and DHO details that no sample file covers."""

import struct
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

import RigolWFM.dho
import RigolWFM.rigol
import RigolWFM.wfm

_FILES = Path(__file__).resolve().parent / "files"
_TRIGGER_MODE = 142  # offset of trigger_mode in a DS1000E file


def test_trigger_fields_that_cannot_be_read():
    """Fields with unknown values are left out."""
    assert not RigolWFM.rigol._trig_header_dict(object())
    assert RigolWFM.rigol.describe_trigger_block({}) == ""


@pytest.mark.parametrize("model", ["E", "D"])
def test_alternating_trigger(tmp_path, model):
    """Each channel has its own trigger in the alternating mode."""
    data = bytearray((_FILES / "wfm" / "DS1102E-A.wfm").read_bytes())
    data[_TRIGGER_MODE] = 4
    path = tmp_path / "alt.wfm"
    path.write_bytes(data)
    waveform = RigolWFM.wfm.Wfm.from_file(str(path), model)
    assert waveform.trigger_info["mode"] == "alt"
    text = waveform.describe()
    assert "Mode     = alt" in text
    assert "Trigger 1:" in text
    assert "Trigger 2:" in text
    waveform.trigger_info = {"mode": "alt"}
    assert "Trigger 1:" not in waveform.describe()


def _levels(**changes):
    """Return a block of trigger levels in microvolts."""
    levels = {f"ch{n}_level_uv": n * 1_000_000 for n in range(1, 5)} | {"ext_level_uv": 0}
    return SimpleNamespace(**(levels | changes))


def _with_setup(setup):
    """Return a waveform with only the setup and four 10x probes."""
    return SimpleNamespace(header=SimpleNamespace(setup=setup, ch=[SimpleNamespace(probe_value=10)] * 4))


@pytest.mark.parametrize("source, level", [("ch2", 20.0), ("line", None)])
def test_ds4000_trigger(source, level):
    """Levels include the probe factor."""
    setup = SimpleNamespace(
        modern_trigger_levels=_levels(),
        modern_trigger_mode=SimpleNamespace(name="edge"),
        modern_trigger_source=SimpleNamespace(name=source),
    )
    info = RigolWFM.rigol._decode_ds4000_trigger(_with_setup(setup))
    assert (info["mode"], info["source"], info.get("level")) == ("Edge", source.upper(), level)


def test_ds4000_trigger_of_older_firmware():
    """Older files have only the levels, or nothing."""
    decode = RigolWFM.rigol._decode_ds4000_trigger
    info = decode(_with_setup(SimpleNamespace(legacy_trigger_levels=_levels())))
    assert info == {"input_levels": {"CH1": 10.0, "CH2": 20.0, "CH3": 30.0, "CH4": 40.0, "EXT": 0.0}}
    assert not decode(_with_setup(SimpleNamespace()))
    assert not decode(_with_setup(None))


@pytest.mark.parametrize(
    "fields, expected",
    [
        ({"trigger_source_primary": 1, "trigger_source_shadow": 1, "trigger_mode_code": 30}, ("CH2", 2.0, "Edge")),
        ({"trigger_source_primary": 3, "trigger_source_shadow": 3, "trigger_mode_code": 99}, ("AC LINE", None, None)),
        ({"trigger_source_primary": 1, "trigger_source_shadow": 0}, (None, None, None)),
        ({"trigger_source_primary": 77, "trigger_source_shadow": 77}, (None, None, None)),
        ({}, (None, None, None)),
    ],
)
def test_ds2000_trigger(fields, expected):
    """The source is used only when both copies in the file agree."""
    info = RigolWFM.rigol._decode_ds2000_trigger(_with_setup(SimpleNamespace(trigger_levels=_levels(), **fields)))
    assert (info.get("source"), info.get("level"), info.get("mode")) == expected


def test_ds2000_trigger_without_settings():
    """Files without trigger settings have no trigger information."""
    decode = RigolWFM.rigol._decode_ds2000_trigger
    assert not decode(_with_setup(None))
    assert not decode(_with_setup(SimpleNamespace()))
    zero = _levels(ch1_level_uv=0, ch2_level_uv=0)
    assert not decode(_with_setup(SimpleNamespace(trigger_levels=zero)))


# ---------------------------------------------------------------------------
# DHO files
# ---------------------------------------------------------------------------

_SCALE = 1e-4  # volts per count


def _block(block_id: int, block_type: int, content: bytes) -> bytes:
    """Return one uncompressed metadata block."""
    return struct.pack("<6H", block_id, block_type, len(content), len(content), len(content), 0) + content


def _channel_params(center: float) -> bytes:
    """Return the DHO1000 settings of one channel."""
    return b"\0" + struct.pack("<q", round(_SCALE * 750e9)) + bytes(29) + struct.pack("<q", round(center * 1e8))


def _data_section(total: int, points: int, ticks: int, codes: bytes = bytes(16)) -> bytes:
    """Return the header of the samples and the samples."""
    return struct.pack("<Q8sI4xII8x", total, b"\x1f\x0a\xc6\x6f", ticks, points, points) + codes


def _dho_file(blocks: bytes, data: bytes) -> bytes:
    """Return a whole DHO1000 file."""
    return bytes(24) + blocks + bytes(12) + bytes(40) + data


def test_dho_synthetic_file(tmp_path):
    """Volts are measured from the center, and unnamed scopes are called DHO1000."""
    codes = np.array([32768, 32868, 32668, 32768], dtype="<u2")
    path = tmp_path / "a.wfm"
    path.write_bytes(_dho_file(_block(1, 9, _channel_params(0.5)), _data_section(4, 4, 3, codes.tobytes())))
    header = RigolWFM.rigol.dho_from_file(str(path)).header
    np.testing.assert_allclose(header.channel_data[0], [-0.5, -0.49, -0.51, -0.5], atol=1e-6)
    assert header.model == "DHO1000"
    assert header.x_increment == pytest.approx(3e-8)
    assert header.x_origin == pytest.approx(-6e-8)


@pytest.mark.parametrize(
    "data, message",
    [
        (bytes(10), "too small"),
        (bytes(100), "No valid metadata"),
        (_dho_file(_block(1, 6, bytes(40)), _data_section(4, 4, 1)), "voltage calibration"),
        (_dho_file(_block(1, 9, _channel_params(0)), b""), "locate data section"),
        (_dho_file(_block(1, 9, _channel_params(0)), _data_section(400, 400, 1)), "too small"),
    ],
)
def test_dho_damaged_files(tmp_path, data, message):
    """Each kind of damage has its own message."""
    path = tmp_path / "a.wfm"
    path.write_bytes(data)
    with pytest.raises(ValueError, match=message):
        RigolWFM.dho.from_file(str(path))


@pytest.mark.parametrize(
    "total, points, ticks, expected",
    [
        (464, 200, 5, (200, 2, 5e-8)),  # the total is a little too large in DHO1000 files
        (8, 0, 5, (8, 1, 5e-8)),
        (8, 8, 0, (8, 1, 1e-8)),
        (900, 100, 5, None),  # nine channels
        (3_000_000_001, 100, 5, None),
    ],
)
def test_dho_data_section(total, points, ticks, expected):
    """The number of channels is found from the number of samples."""
    found = RigolWFM.dho._find_data_section(_data_section(total, points, ticks), 0)
    if expected is None:
        assert found is None
    else:
        assert found is not None
        assert (found[0], found[1]) == expected[:2]
        assert found[3] == pytest.approx(expected[2])


@pytest.mark.parametrize("name, slot", [("CH2", 1), ("C3", 2), ("CH9", 7), ("CHX", 7), ("MATH", 7), ("", 7)])
def test_dho_channel_names(name, slot):
    """Names that are not CH1 to CH4 use the next free slot."""
    assert RigolWFM.dho._channel_slot(name, fallback=7) == slot


def test_dho_bin_with_unsupported_samples(tmp_path):
    """Only float32 samples can be read."""
    data = bytearray((_FILES / "bin" / "DHO824-ch1.bin").read_bytes())
    (header_size,) = struct.unpack_from("<I", data, 16)
    struct.pack_into("<H", data, 16 + header_size + 4, 5)  # buffer_type = digital
    path = tmp_path / "a.bin"
    path.write_bytes(data)
    with pytest.raises(ValueError, match="Unsupported DHO .bin waveform buffer"):
        RigolWFM.dho.from_file(str(path))


def test_dho_is_bin_file(tmp_path):
    """A missing file is not a `.bin` file."""
    assert RigolWFM.dho.is_bin_file(str(_FILES / "bin" / "DHO1074.bin"))
    assert not RigolWFM.dho.is_bin_file(str(tmp_path / "missing.bin"))


@pytest.mark.parametrize("padding", [0, 12])
@pytest.mark.parametrize("points", [10_000, 1_000_000, 10_000_000, 25_000_000])
def test_dho_sample_count_ending_in_zeros(points, padding):
    """The zeros in the count of samples are not padding."""
    data = bytes(padding) + _data_section(4 * points, points, 5)
    found = RigolWFM.dho._find_data_section(data, 0, is_dho800=True)
    assert found is not None
    n_pts, channels, _, x_increment, start = found
    assert (n_pts, channels, start) == (points, 4, padding + 40)
    assert x_increment == pytest.approx(4e-9)


@pytest.mark.parametrize(
    "contents, model",
    [
        ([b"\1\2", b"..DHO1074\0more"], "DHO1074"),
        ([b"MSO5074"], "MSO5074"),
        ([b"DHO4804" + b"x" * 20], "DHO4804" + "x" * 13),
        ([b"none"], ""),
    ],
)
def test_dho_model_name(contents, model):
    """The name is the first printable text that starts like a model."""
    assert RigolWFM.dho._parse_model([(None, content, 0) for content in contents]) == model
