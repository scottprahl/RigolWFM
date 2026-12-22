"""Tests of the interface that every hand-written format adapter shares."""

import pytest

import RigolWFM.agilent
import RigolWFM.dho
import RigolWFM.isf
import RigolWFM.lecroy
import RigolWFM.mso5000
import RigolWFM.mso7000_8000
import RigolWFM.rohde_schwarz
import RigolWFM.siglent
import RigolWFM.tek
import RigolWFM.yokogawa

_WAVEFORMS = {
    "agilent_bin": RigolWFM.agilent.AgilentWaveform,
    "bin5000": RigolWFM.mso5000.Mso5000Waveform,
    "bin7000_8000": RigolWFM.mso7000_8000.Mso7000_8000Waveform,
    "dho1000": RigolWFM.dho.DhoWaveform,
    "lecroy_trc": RigolWFM.lecroy.LeCroyWaveform,
    "rohde_schwarz_bin": RigolWFM.rohde_schwarz.RohdeSchwarzWaveform,
    "siglent_bin": RigolWFM.siglent.SiglentWaveform,
    "tek_isf": RigolWFM.isf.IsfWaveform,
    "tek_wfm": RigolWFM.tek.TekWaveform,
    "yokogawa_wfm": RigolWFM.yokogawa.YokogawaWaveform,
}


@pytest.mark.parametrize("name", _WAVEFORMS)
def test_parser_name(name):
    """The parser name selects the method of `Channel` that reads the samples."""
    waveform = _WAVEFORMS[name]()
    assert waveform.parser_name == name
    assert str(waveform) == f"x.{name}"


@pytest.mark.parametrize("name", _WAVEFORMS)
def test_header_timing(name):
    """Ten divisions span the capture, and an empty capture has a usable default."""
    header = _WAVEFORMS[name]().header
    assert header.time_scale == 1e-3
    assert header.points == 0

    header.n_pts = 500
    header.x_increment = 2e-6
    header.model = "SCOPE"
    assert header.points == 500
    assert header.seconds_per_point == 2e-6
    assert header.time_scale == pytest.approx(500 * 2e-6 / 10)
    assert header.model_number == "SCOPE"


@pytest.mark.parametrize("name", ["agilent_bin", "bin5000", "bin7000_8000", "rohde_schwarz_bin"])
def test_header_prefers_the_displayed_range(name):
    """A recorded display range sets the time per division."""
    header = _WAVEFORMS[name]().header
    header.n_pts = 500
    header.x_display_range = 0.02
    assert header.time_scale == pytest.approx(0.002)


def test_mso5000_time_offset():
    """The offset is the distance from the trigger to the middle of the capture."""
    header = RigolWFM.mso5000.Header()
    header.x_origin = 3e-3
    assert header.time_offset == pytest.approx(-3e-3)
    header.n_pts = 1000
    header.x_increment = 1e-5
    assert header.time_offset == pytest.approx(2e-3)


@pytest.mark.parametrize(
    "module",
    [
        RigolWFM.dho,
        RigolWFM.isf,
        RigolWFM.lecroy,
        RigolWFM.mso5000,
        RigolWFM.siglent,
        RigolWFM.tek,
        RigolWFM.yokogawa,
    ],
)
def test_calibrated_channels_need_no_more_scaling(module):
    """Adapters return volts, so `Channel` must not scale them again."""
    channel = module.ChannelHeader("CH1", enabled=True)
    assert channel.y_scale == 1.0
    assert channel.y_offset == 0.0
