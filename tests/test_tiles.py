"""Serving a checkpointed dataset under the viewer's chunking."""

import json

import numcodecs
import numpy as np
import pytest
from catalog_fixtures import write_zarr

from aa_si_echogram_gl import fixtures, tiles


@pytest.fixture
def stored(tmp_path):
    """Sv as compute_sv checkpoints it: every channel, ping and sample in one chunk."""
    ds = fixtures.synthetic(n_channels=3, n_pings=2500, n_samples=1300, gps=False)
    ds["Sv"].encoding = {"chunks": ds["Sv"].shape}
    path = tmp_path / "sv.zarr"
    write_zarr(ds, path, consolidated=True)
    return ds, str(path)


def chunk(source, key):
    meta = json.loads(source.read("Sv/.zarray"))
    raw = numcodecs.Zstd().decode(source.read(key))
    return np.frombuffer(raw, dtype="<f4").reshape(meta["chunks"])


def test_the_variable_is_served_one_channel_a_tile(stored):
    _, path = stored
    source = tiles.TileSource(path)
    meta = json.loads(source.read("Sv/.zarray"))
    assert meta["chunks"] == [1, 2048, 1024]
    assert meta["shape"] == [3, 2500, 1300]
    assert meta["compressor"]["id"] == "zstd"
    assert json.loads(source.read("Sv/.zattrs"))["_ARRAY_DIMENSIONS"] == [
        "channel",
        "ping_time",
        "range_sample",
    ]


def test_a_chunk_holds_the_values_it_names(stored, monkeypatch):
    ds, path = stored
    monkeypatch.setattr(tiles, "LOADED", tiles.Loaded())
    source = tiles.TileSource(path)
    found = chunk(source, "Sv/2.1.1")
    expected = ds["Sv"].values[2, 2048:2500, 1024:1300].astype("<f4")
    assert np.array_equal(found[0, :452, :276], expected, equal_nan=True)
    # The edge is padded to the full chunk, as zarr v2 stores it.
    assert np.isnan(found[0, 452:, :]).all()
    assert np.isnan(found[0, :, 276:]).all()


def test_a_source_chunk_is_read_once_for_every_tile_over_it(tmp_path, monkeypatch):
    """Sv as a combined step checkpoints it: every channel in chunks of pings."""
    ds = fixtures.synthetic(n_channels=3, n_pings=2500, n_samples=1300, gps=False)
    ds["Sv"].encoding = {"chunks": (3, 900, 1300)}
    path = str(tmp_path / "sv.zarr")
    write_zarr(ds, path, consolidated=True)
    monkeypatch.setattr(tiles, "LOADED", tiles.Loaded())
    source = tiles.TileSource(path)
    reads = []
    read = source._read

    def counted(bounds):
        reads.append(bounds)
        return read(bounds)

    monkeypatch.setattr(source, "_read", counted)

    # The first tile of pings ends inside the third source chunk.
    found = chunk(source, "Sv/0.0.0")
    expected = ds["Sv"].values[0, :2048, :1024].astype("<f4")
    assert np.array_equal(found[0], expected, equal_nan=True)
    assert [bounds[1] for bounds in reads] == [(0, 900), (900, 1800), (1800, 2500)]

    # Another channel, and the tiles beside it, lie in the chunks already held.
    for key in ["Sv/1.0.0", "Sv/2.1.1", "Sv/0.1.0"]:
        chunk(source, key)
    assert len(reads) == 3
    found = chunk(source, "Sv/1.1.0")
    expected = ds["Sv"].values[1, 2048:2500, :1024].astype("<f4")
    assert np.array_equal(found[0, :452], expected, equal_nan=True)


def test_keys_outside_the_variable_are_absent(stored):
    _, path = stored
    source = tiles.TileSource(path)
    assert source.read("depth/.zarray") is None
    assert source.read("Sv/9.0.0") is None
    assert source.read("Sv/not.a.chunk") is None
    assert json.loads(source.read(".zgroup")) == {"zarr_format": 2}


def test_a_loaded_array_is_held_once_within_the_budget():
    held = tiles.Loaded(budget=100)
    loads = []

    def load(n):
        def run():
            loads.append(n)
            return np.zeros(n, dtype="u1")
        return run

    held.get("a", load(60))
    held.get("a", load(60))
    held.get("b", load(60))
    assert loads == [60, 60]
    assert list(held.held) == ["b"]
