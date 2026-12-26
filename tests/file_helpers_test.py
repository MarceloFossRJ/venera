from pathlib import Path

import pytest

import venera.file_helpers as mod

# --- round_up ---


def test_round_up_default_and_decimals() -> None:
    assert mod.round_up(1.2) == 2.0
    assert mod.round_up(1.234, 2) == 1.24
    assert mod.round_up(0, 2) == 0.0


# --- is_media_file ---


@pytest.mark.parametrize(
    "name,expected",
    [
        ("clip.mov", True),
        ("song.mp3", True),
        ("photo.png", True),
        ("notes.txt", False),
        ("archive.zip", False),
        ("no_extension", False),
    ],
)
def test_is_media_file(name: str, expected: bool) -> None:
    assert mod.is_media_file(name) is expected


# --- get_current_path ---


def test_get_current_path_with_valid_dir(tmp_path: Path) -> None:
    assert mod.get_current_path(str(tmp_path)) == tmp_path


def test_get_current_path_none_uses_cwd(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.chdir(tmp_path)
    assert mod.get_current_path(None) == tmp_path


def test_get_current_path_invalid_raises(tmp_path: Path) -> None:
    file_path = tmp_path / "not_a_dir.txt"
    file_path.write_text("hi", encoding="utf-8")

    with pytest.raises(NotADirectoryError):
        mod.get_current_path(str(file_path))


# --- get_file_list ---


def test_get_file_list_excludes_subdirectories(tmp_path: Path) -> None:
    f1 = tmp_path / "a.mov"
    f2 = tmp_path / "b.txt"
    f1.write_bytes(b"1234")
    f2.write_bytes(b"12")
    (tmp_path / "subdir").mkdir()

    result = mod.get_file_list(str(tmp_path))
    assert set(result) == {f1}


# --- get_file_metadata & MediaFile ---


def test_get_file_metadata_rounds_up_kbytes(tmp_path: Path) -> None:
    f = tmp_path / "sample.bin"
    f.write_bytes(b"x" * 1500)  # 1500 / 1024 = 1.4648... -> 1.47

    meta = mod.get_file_metadata(str(tmp_path), "sample.bin")
    assert meta == {"size_kbytes": 1.47}


def test_get_file_list_id_yields_media_files(tmp_path: Path) -> None:
    clip = tmp_path / "clip.mov"
    clip.write_bytes(b"x" * 2048)
    (tmp_path / "nested").mkdir()

    items = list(mod.get_file_list_id(str(tmp_path)))
    assert len(items) == 1

    item = items[0]
    assert isinstance(item, mod.MediaFile)
    assert item.name == "clip.mov"
    assert item.id == hash("clip.mov")
    assert item.file_path == tmp_path
    assert item.file == clip
    assert item.size_kbytes == 2.0


# --- append_suffix_to_stem ---


@pytest.mark.parametrize(
    "name,expected",
    [
        ("clip.mov", "clip_merged.mov"),
        ("clip", "clip_merged"),
        ("archive.tar.gz", "archive.tar_merged.gz"),
        (".hidden", ".hidden_merged"),
        ("my clip.MOV", "my clip_merged.MOV"),
    ],
)
def test_append_suffix_to_stem_default_suffix(name: str, expected: str) -> None:
    assert mod.append_suffix_to_stem(name) == expected


def test_append_suffix_to_stem_custom_suffix() -> None:
    assert mod.append_suffix_to_stem("clip.mov", "_v2") == "clip_v2.mov"


# --- send_to_trash_files ---
# send2trash is always faked: the tests must never touch the real Trash.


@pytest.fixture
def fake_trash(monkeypatch: pytest.MonkeyPatch) -> list[Path]:
    """Record what would be trashed, and remove it from disk like the real Trash."""
    trashed: list[Path] = []

    def fake_send2trash(path) -> None:
        trashed.append(Path(path))
        Path(path).unlink()

    monkeypatch.setattr(mod, "send2trash", fake_send2trash)
    return trashed


def make_files(folder: Path, *names: str) -> list[Path]:
    paths = [folder / name for name in names]
    for p in paths:
        p.write_bytes(b"\x00")
    return paths


def test_send_to_trash_files_trashes_all_media_files(
    tmp_path: Path, fake_trash: list[Path]
) -> None:
    files = make_files(tmp_path, "a.mov", "b.mov")

    not_trashed = mod.send_to_trash_files(files)

    assert not_trashed == []
    assert fake_trash == files
    assert not any(f.exists() for f in files)


def test_send_to_trash_files_empty_list(fake_trash: list[Path]) -> None:
    assert mod.send_to_trash_files([]) == []
    assert fake_trash == []


def test_send_to_trash_files_non_media_file_does_not_stop_later_files(
    tmp_path: Path, fake_trash: list[Path]
) -> None:
    a, notes, b = make_files(tmp_path, "a.mov", "notes.txt", "b.mov")

    not_trashed = mod.send_to_trash_files([a, notes, b])

    assert fake_trash == [a, b]
    assert not_trashed == [notes]
    assert notes.exists()


def test_send_to_trash_files_skips_and_reports_missing_file(
    tmp_path: Path, fake_trash: list[Path]
) -> None:
    (a,) = make_files(tmp_path, "a.mov")
    missing = tmp_path / "gone.mov"

    not_trashed = mod.send_to_trash_files([missing, a])

    assert fake_trash == [a]
    assert not_trashed == [missing]


def test_send_to_trash_files_skips_directories(
    tmp_path: Path, fake_trash: list[Path]
) -> None:
    folder = tmp_path / "clips.mov"  # a directory that looks like a media file
    folder.mkdir()

    assert mod.send_to_trash_files([folder]) == [folder]
    assert fake_trash == []
    assert folder.is_dir()


def test_send_to_trash_files_oserror_on_one_file_does_not_stop_others(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    a, locked, b = make_files(tmp_path, "a.mov", "locked.mov", "b.mov")
    trashed: list[Path] = []

    def flaky_send2trash(path) -> None:
        if Path(path) == locked:
            raise PermissionError("Operation not permitted")
        trashed.append(Path(path))

    monkeypatch.setattr(mod, "send2trash", flaky_send2trash)

    not_trashed = mod.send_to_trash_files([a, locked, b])

    assert trashed == [a, b]
    assert not_trashed == [locked]
    assert "locked.mov" in caplog.text
