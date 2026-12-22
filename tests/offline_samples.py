"""Read the sample files used in the notebooks from this checkout.

The notebooks download their samples from GitHub, so that a reader can run one
on its own.  Every one of those files is also in ``tests/files``, so the tests
replace each function that the notebooks download with.  This does not depend on
the network, and tests the samples in this checkout instead of the published
ones.  ``conftest.py`` calls ``install()`` in the kernel of every notebook.
"""

import functools
import shutil
import urllib.parse
import urllib.request
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import requests

from RigolWFM.wfm import Wfm

SAMPLES = Path(__file__).resolve().parent / "files"
PREFIX = "https://raw.githubusercontent.com/scottprahl/RigolWFM/main/tests/files/"


def local_copy(url):
    """Return the path of the sample at a URL, or None if it is not a sample."""
    text = str(getattr(url, "full_url", url))
    if not text.startswith(PREFIX):
        return None
    path = SAMPLES / urllib.parse.unquote(urllib.parse.urlparse(text[len(PREFIX) :]).path)
    return path if path.is_file() else None


def _serve(owner, name, read_local):
    """Replace a function that takes a URL with one that reads samples from this checkout."""
    original = getattr(owner, name)

    @functools.wraps(original)
    def wrapper(url, *args, **kwargs):
        path = local_copy(url)
        return original(url, *args, **kwargs) if path is None else read_local(path, *args, **kwargs)

    setattr(owner, name, wrapper)


def _copy(path, filename, *_args, **_kwargs):
    """Imitate urlretrieve."""
    shutil.copyfile(path, filename)
    return str(filename), None


def _response(path, **_kwargs):
    """Imitate the parts of a requests response that the notebooks use."""
    data = path.read_bytes()
    return SimpleNamespace(
        content=data, status_code=200, text=data.decode("utf-8", "replace"), raise_for_status=lambda: None
    )


def install():
    """Serve samples from this checkout until python exits."""
    _serve(Wfm, "from_url", Wfm.from_file)
    _serve(urllib.request, "urlretrieve", _copy)
    _serve(urllib.request, "urlopen", lambda path, *_args, **_kwargs: path.open("rb"))
    _serve(requests, "get", _response)
    for name in ("genfromtxt", "loadtxt"):
        _serve(np, name, getattr(np, name))
