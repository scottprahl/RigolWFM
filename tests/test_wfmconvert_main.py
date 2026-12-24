"""Tests of the command line that run in this process, mostly of its error messages."""

import io
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import matplotlib.image
import numpy as np
import pytest

import RigolWFM.wfm
from RigolWFM import wfmconvert

_FILES = Path(__file__).resolve().parent / "files"
_DS1102E = str(_FILES / "wfm" / "DS1102E-A.wfm")
_LOGIC = str(_FILES / "bin" / "MSO5074-C.bin")
_FOUR_CHANNELS = str(_FILES / "bin" / "DHO1074.bin")


@pytest.fixture(name="run")
def _run(monkeypatch, capsys, tmp_path):
    """Return a function that runs `wfmconvert` and returns its exit code and output."""

    def run(*arguments):
        command = ["wfmconvert", "--output-dir", str(tmp_path), *arguments]
        monkeypatch.setattr(sys, "argv", command)
        code = 0
        try:
            wfmconvert.main()
        except SystemExit as error:
            code = error.code
        captured = capsys.readouterr()
        return code, captured.out, captured.err

    return run


@pytest.mark.parametrize("action", ["csv", "pwl", "npz", "mat", "wav", "png"])
def test_existing_files_are_kept(run, tmp_path, action):
    """Files are replaced only with --force."""
    path = tmp_path / f"DS1102E-A.{action}"
    path.write_text("mine")
    code, output, _ = run("--channel", "1", action, _DS1102E)
    assert (code, path.read_text()) == (0, "mine")
    assert "use --force" in output
    assert run("--channel", "1", "--force", "--dpi", "20", action, _DS1102E)[0] == 0
    assert path.read_bytes() != b"mine"


def test_png(run, tmp_path):
    """The size of the picture follows --dpi."""
    assert run("--dpi", "50", "png", _DS1102E)[0] == 0
    height, width = matplotlib.image.imread(tmp_path / "DS1102E-A.png").shape[:2]
    assert width == pytest.approx(10 * 50, rel=0.05)
    assert height == pytest.approx(6 * 50, rel=0.05)


def test_wav_channels(run, tmp_path):
    """One or two channels can be saved as sound."""
    code, _, errors = run("wav", _FOUR_CHANNELS)
    assert code == 1
    assert "at most 2 channels" in errors
    code, _, errors = run("wav", _LOGIC)
    assert code == 1
    assert "no selected analog channels" in errors
    assert run("--channel", "12", "wav", _FOUR_CHANNELS)[0] == 0
    assert (tmp_path / "DHO1074.wav").stat().st_size == 44 + 4 * 10000


@pytest.mark.parametrize("action", ["npz", "mat", "wav"])
def test_failed_exports(run, monkeypatch, action):
    """The reason for a failure is shown."""

    def fail(*_args, **_kwargs):
        raise ValueError("nothing to save")

    monkeypatch.setattr(RigolWFM.wfm.Wfm, action, fail)
    code, _, errors = run("--channel", "1", action, _DS1102E)
    assert code == 1
    assert "wfmconvert error: nothing to save" in errors


def test_pwl_without_analog_channels(run):
    """A logic capture has nothing to save."""
    code, _, errors = run("pwl", _LOGIC)
    assert code == 1
    assert "No analog channels" in errors


@pytest.fixture(name="sigrok")
def _sigrok(monkeypatch):
    """Return a function that replaces `sigrok-cli`."""

    def install(action):
        monkeypatch.setattr(wfmconvert.shutil, "which", lambda _name: "sigrok-cli")
        monkeypatch.setattr(wfmconvert.subprocess, "run", action)

    return install


def test_sigrok(run, tmp_path, sigrok):
    """The samples are sent to sigrok-cli, and existing files are kept."""
    commands = []

    def save(command, **_options):
        commands.append((command, Path(command[command.index("-i") + 1]).read_text(encoding="utf-8")))
        Path(command[-1]).write_text("saved")

    sigrok(save)
    assert run("sigrok", _DS1102E)[0] == 0
    command, samples = commands[0]
    assert command[-1] == str(tmp_path / "DS1102E-A.sr")
    assert command[2].startswith("csv:")
    assert samples.startswith("X,CH 1 (V)")
    code, _, errors = run("sigrok", _DS1102E)
    assert code == 1
    assert "use --force" in errors
    assert len(commands) == 1


def test_sigrok_failures(run, sigrok, monkeypatch):
    """Each way that sigrok-cli can fail has its own message."""

    def exit_with_error(command, **_options):
        raise subprocess.CalledProcessError(3, command, stderr="bad input")

    def crash(*_args, **_options):
        raise OSError("no memory")

    sigrok(exit_with_error)
    assert "sigrok-cli failed with error: bad input" in run("sigrok", _DS1102E)[2]
    sigrok(crash)
    assert "unexpected error occurred: no memory" in run("sigrok", _DS1102E)[2]
    sigrok(lambda *_args, **_options: None)
    code, _, errors = run("sigrok", _DS1102E)
    assert code == 1
    assert "did not produce a usable output file" in errors
    monkeypatch.setattr(RigolWFM.wfm.Wfm, "sigrokcsv", lambda _self: "")
    assert "No analog or digital channels" in run("sigrok", _DS1102E)[2]


@pytest.mark.parametrize(
    "times, expected",
    [([], ""), ([0.0], "csv:start_line=1:header=true:column_formats=t,l"), ([1.0, 1.0], None)],
)
def test_sigrok_format_without_a_sample_rate(times, expected):
    """The sample rate is left out when it is not known."""
    waveform = SimpleNamespace(_csv_series=lambda: (np.array(times), [("D0", "digital", np.zeros(len(times)))]))
    text = wfmconvert._sigrok_csv_input_format(waveform)
    if expected is None:
        assert "samplerate" not in text
    else:
        assert text == expected


@pytest.mark.parametrize(
    "arguments, code, message",
    [
        (["--model", "toaster", "info", _DS1102E], 2, "unsupported model 'toaster'"),
        (["info"], 2, "required"),
        ([_DS1102E], 2, "missing action verb"),
        (["--output-dir", "/no/such/folder", "info", _DS1102E], 1, "does not exist"),
        (["info", "missing.wfm"], 1, "file not found: 'missing.wfm'"),
        (["--model", "E", "info", "missing.wfm"], 1, "file not found: 'missing.wfm'"),
        (["--model", "E", "info", str(_FILES)], 1, "could not read"),
        (["info", __file__], 1, "Could not detect or parse"),
        (["--model", "LeCroy", "info", _DS1102E], 1, "do not follow the selected oscilloscope model format 'LeCroy'"),
        (["--trim", "soon", "info", _DS1102E], 1, "Invalid number format"),
        (["--trim", "0", "info", _DS1102E], 1, "positive duration"),
    ],
)
def test_errors(run, arguments, code, message):
    """Mistakes are explained."""
    result = run(*arguments)
    assert result[0] == code
    assert message in result[2]


def test_wildcards(run):
    """Windows shells do not expand wildcards, so `wfmconvert` does."""
    code, output, _ = run("info", str(_FILES / "wfm" / "DS1102E-[AB].wfm"))
    assert code == 0
    assert "DS1102E-A.wfm" in output
    assert "DS1102E-B.wfm" in output
    code, _, errors = run("info", "missing*.wfm")
    assert code == 1
    assert "file not found: 'missing*.wfm'" in errors


@pytest.mark.parametrize("action", ["csv", "pwl", "npz", "mat", "wav", "png"])
def test_output_that_cannot_be_written(run, tmp_path, action):
    """The reason is shown, such as when Excel has the file open on Windows."""
    (tmp_path / f"DS1102E-A.{action}").mkdir()
    code, _, errors = run("--channel", "1", action, _DS1102E)
    assert code == 1
    assert "wfmconvert error: [Errno" in errors


@pytest.mark.parametrize("arguments", [["--help"], ["info", _DS1102E]])
@pytest.mark.parametrize("encoding", ["ascii", "cp932", "cp1252"])
def test_output_encodings(arguments, encoding):
    """Characters that the encoding does not have are replaced, instead of failing."""
    result = subprocess.run(
        [sys.executable, "-P", "-m", "RigolWFM.wfmconvert", *arguments],
        env=os.environ | {"PYTHONIOENCODING": encoding, "PYTHONUTF8": "0"},
        capture_output=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout


def test_output_without_an_encoding(run, monkeypatch):
    """Output that is only text in memory also works."""
    stream = io.StringIO()
    monkeypatch.setattr(sys, "stdout", stream)
    assert run("info", _DS1102E)[0] == 0
    assert "DS1000E" in stream.getvalue()


def test_no_valid_channels(run):
    """Channels are numbered from 1 to 4."""
    code, output, _ = run("--channel", "9", "info", _DS1102E)
    assert code == 1
    assert "No valid channels" in output


def test_unknown_scope(run, monkeypatch):
    """The list of scopes is shown when the detected one is not supported."""
    monkeypatch.setattr(RigolWFM.wfm, "detect_model", lambda _name: "toaster")
    code, _, errors = run("info", _DS1102E)
    assert code == 1
    assert "Unknown oscilloscope type: 'TOASTER'" in errors


def test_info(run):
    """The settings are printed, and trimming changes them."""
    code, output, errors = run("info", _DS1102E)
    assert code == 0
    assert "Detected model: E" in errors
    assert "File Model   = DS1000E" in output
    assert run("--trim", "1us", "info", _DS1102E)[1] != output
