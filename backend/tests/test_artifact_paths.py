from pathlib import Path

import pytest


@pytest.mark.parametrize("from_backend", [False, True])
def test_artifact_root_is_relative_to_backend(monkeypatch, from_backend):
    backend = Path(__file__).resolve().parents[1]
    monkeypatch.chdir(backend if from_backend else backend.parent)

    from app.scripts.split_large_topics_io import ARTIFACT_ROOT

    assert ARTIFACT_ROOT == backend / ".artifacts"
