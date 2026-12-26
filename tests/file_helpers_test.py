import os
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


# --- teste file delete


def try_to_delete_a_non_media_files_fails(tmp_path: Path) -> None:
    file_1 = tmp_path / "file-1.txt"
    file_1.touch()
    file_2 = tmp_path / "file-2.txt"
    file_2.touch()
    file_path = [file_1, file_2]
    mod.send_to_trash_files(file_path)
    for file in file_path:
        assert os.path.exists(str(file_path))


def test_file_delete_single_file(tmp_path) -> None:
    clip1 = tmp_path / "clip1.mov"
    clip1.touch()

    file_path = [clip1]
    mod.send_to_trash_files(file_path)
    for file in file_path:
        assert not os.path.exists(str(file_path))


def test_file_delete_multiple_files(tmp_path) -> None:
    clip1 = tmp_path / "clip1.mov"
    clip2 = tmp_path / "clip2.mov"
    clip1.touch()
    clip2.touch()

    file_path = [clip1, clip2]
    mod.send_to_trash_files(file_path)
    for file in file_path:
        assert not os.path.exists(str(file_path))
