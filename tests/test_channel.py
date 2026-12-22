"""Tests of `Channel` that need no waveform file."""

from types import SimpleNamespace

import numpy as np
import pytest

from RigolWFM.channel import Channel, UnitEnum, best_scale

_VOLTS = np.array([0.0, 1.0, -1.0, 0.5], dtype=np.float32)


def _settings(**changes):
    """Return the settings of one enabled channel."""
    settings = {
        "enabled": True,
        "name": "CH1",
        "volt_scale": 0.04,
        "volt_offset": 0.5,
        "volt_per_division": 1.0,
        "probe_value": 1.0,
        "unit": UnitEnum.v,
        "unit_actual": 2,
        "inverted": False,
        "coupling": SimpleNamespace(name="dc"),
    }
    return SimpleNamespace(**(settings | changes))


def _waveform(channels=4, **changes):
    """Return the parts of a parsed waveform that `Channel` reads."""
    header = {
        "ch": [_settings() for _ in range(channels)],
        "seconds_per_point": 1e-3,
        "x_increment": 1e-3,
        "x_origin": 2e-3,
        "time_scale": 1.0,
        "time_offset": 0.0,
        "z_pt_offset": 0,
        "points": 4,
        "storage_depth": 4,
        "firmware_version": "1.0",
    }
    return SimpleNamespace(header=SimpleNamespace(**(header | changes)))


def test_best_scale_of_very_large_numbers():
    """Anything from 1e9 up is in giga-units."""
    assert best_scale(2.5e9) == (1e-9, "G")


@pytest.mark.parametrize(
    "scope",
    [
        "agilent_bin",
        "bin5000",
        "bin7000_8000",
        "lecroy_trc",
        "rohde_schwarz_bin",
        "siglent_bin",
        "tek_isf",
        "tek_wfm",
        "yokogawa_wfm",
        "yokogawa_wvf",
    ],
)
@pytest.mark.parametrize("raw_data", [None, [None]])
def test_calibrated_formats_without_raw_codes(scope, raw_data):
    """Captures that hold only volts report the middle of the ADC range as raw codes."""
    channel = Channel(_waveform(channel_data=[_VOLTS], raw_data=raw_data), 1, scope)
    start = -2e-3 if scope.startswith("bin") else 2e-3
    np.testing.assert_array_equal(channel.raw, [127] * 4)
    np.testing.assert_allclose(channel.volts, _VOLTS)
    np.testing.assert_allclose(channel.times, start + np.arange(4) * 1e-3)


@pytest.mark.parametrize("raw_data", [None, [None]])
def test_dho_without_raw_codes(raw_data):
    """DHO `.bin` files hold only volts, so the raw codes are made from them."""
    channel = Channel(_waveform(channel_data=[_VOLTS], raw_data=raw_data), 1, "dho1000")
    np.testing.assert_array_equal(channel.raw, [(32768 + mv) >> 8 for mv in (0, 1000, -1000, 500)])


def test_channel_missing_from_the_file():
    """A channel number that the file does not have is disabled."""
    channel = Channel(_waveform(channels=1, channel_data=[_VOLTS]), 3, "lecroy_trc")
    assert not channel.enabled
    assert channel.volts is None


def test_ds1000c_only_channel_2():
    """Selecting channel 2 leaves channel 1 without samples."""
    waveform = _waveform()
    waveform.data = SimpleNamespace(ch1=bytes([1, 2]), ch2=bytes([125, 100]))
    assert Channel(waveform, 1, "wfm1000c", selected="2").volts is None
    np.testing.assert_allclose(Channel(waveform, 2, "wfm1000c", selected="2").volts, [-0.5, 0.5])
    assert Channel(waveform, 2, "wfm1000c", selected="1").volts is None


@pytest.mark.parametrize("probe, factor", [(1.0, 1.0), (10.0, 0.1), (0.0, 1.0)])
@pytest.mark.parametrize("number", [1, 2])
def test_ds1000d_removes_the_probe_factor(probe, factor, number):
    """The scales of DS1000D files already include the probe."""
    raw = bytes([125, 100, 150, 125])
    waveform = _waveform(
        ch=[_settings(probe_value=probe)] * 2,
        roll_stop=0,
        ch1_time_offset=0.0,
        ch2_time_offset=0.0,
        ch1_time_scale=1e-3,
        ch2_time_scale=1e-3,
        ch1_memory_depth=4,
        ch2_memory_depth=4,
    )
    waveform.data = SimpleNamespace(ch1=raw, ch2=raw)
    channel = Channel(waveform, number, "wfm1000d")
    np.testing.assert_allclose(channel.volts, factor * (np.array([0, 1.0, -1.0, 0]) - 0.5))
    assert channel.volt_per_division == pytest.approx(factor)
    assert channel.volt_offset == pytest.approx(0.5 * factor)
    assert Channel(waveform, number, "wfm1000d", selected="4").volts is None
    assert Channel(waveform, 3, "wfm1000d").volts is None


@pytest.mark.parametrize("scope", ["wfm2000", "wfm6000"])
@pytest.mark.parametrize("number", [1, 2, 3, 4])
def test_four_channel_scopes(scope, number):
    """Each channel gets its own samples, and more counts mean more volts."""
    raw = {f"raw_{n}": bytes([127, 127 + n, 127 - n, 127]) for n in range(1, 5)}
    enabled = SimpleNamespace(interwoven=False, **{f"channel_{n}": True for n in range(1, 5)})
    waveform = _waveform(enabled=enabled, channel_offset=[512] * 4, **raw)
    channel = Channel(waveform, number, scope)
    np.testing.assert_allclose(channel.volts, 0.04 * np.array([0, number, -number, 0]) - 0.5)


def test_trim_without_samples():
    """There is nothing to trim when a channel is not selected."""
    channel = Channel(_waveform(channel_data=[_VOLTS]), 1, "lecroy_trc", selected="2")
    assert channel.trim_window(1.0) is None
    channel.trim(1.0)
    channel.trim_to(0.0, 1.0)
    assert channel.times is None


def test_trim_with_only_times():
    """Trimming works when the raw codes and volts are missing."""
    channel = Channel(_waveform(channel_data=[_VOLTS]), 1, "lecroy_trc")
    channel.raw = channel.volts = None
    channel.trim_to(2.5e-3, 4.5e-3)
    np.testing.assert_allclose(channel.times, [3e-3, 4e-3])
    assert channel.points == 2


def test_unknown_format():
    """A format without a method leaves the channel empty."""
    channel = Channel(_waveform(channel_data=[_VOLTS]), 1, "unknown")
    assert (channel.raw, channel.volts, channel.times) == (None, None, None)
