import json
import shutil
import subprocess
from pathlib import Path
from unittest.mock import MagicMock

import pytest

import venera.media_transform as mod

HEIGHTS: dict[str, int] = {
    1080: 1920,
    720: 1280,
    540: 960,
}


@pytest.fixture
def capture_ffmpeg(monkeypatch: pytest.MonkeyPatch):
    """Intercept subprocess.run, verify the concat list file while it exists, and record calls."""
    calls: list[dict] = []

    def fake_run(cmd: list[str], check: bool = False) -> MagicMock:
        list_path = Path(cmd[cmd.index("-i") + 1])
        assert list_path.exists(), (
            "Concat list file should exist during ffmpeg execution"
        )
        list_content = list_path.read_text(encoding="utf-8")

        output_path = Path(cmd[-1])
        output_path.write_bytes(b"fake-mov-data")

        calls.append(
            {
                "cmd": cmd,
                "check": check,
                "list_content": list_content,
                "output_path": output_path,
            }
        )
        return MagicMock(returncode=0)

    monkeypatch.setattr(mod.subprocess, "run", fake_run)
    return calls


# Test collect_inputs


def test_collect_inputs_preserves_explicit_file_order(tmp_path: Path) -> None:
    b = tmp_path / "b.mov"
    a = tmp_path / "a.mov"
    b.touch()
    a.touch()

    assert mod.collect_inputs([b, a]) == [b, a]


def test_collect_inputs_directory_sorts_mov_files(tmp_path: Path) -> None:
    (tmp_path / "clip2.mov").touch()
    (tmp_path / "clip1.mov").touch()
    (tmp_path / "notes.txt").touch()
    (tmp_path / "other.mp4").touch()

    assert mod.collect_inputs([tmp_path]) == [
        tmp_path / "clip1.mov",
        tmp_path / "clip2.mov",
    ]


def test_collect_inputs_mixed_files_and_dirs(tmp_path: Path) -> None:
    clips_dir = tmp_path / "clips"
    clips_dir.mkdir()
    (clips_dir / "1.mov").touch()
    extra = tmp_path / "extra.mov"
    extra.touch()

    assert mod.collect_inputs([extra, clips_dir]) == [extra, clips_dir / "1.mov"]


# --- parse_args ---


def test_parse_args_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("sys.argv", ["mov_transform.py", "a.mov", "b.mov"])
    args = mod.parse_args()

    assert args.inputs == [Path("a.mov"), Path("b.mov")]
    assert args.output == Path("merged.mov")
    assert args.resolution == "source"
    assert args.crf == 18
    assert args.preset == "medium"


def test_parse_args_custom_options(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "sys.argv",
        [
            "mov_transform.py",
            "clips/",
            "-o",
            "out/final.mov",
            "--resolution",
            "720p",
            "--crf",
            "22",
            "--preset",
            "fast",
        ],
    )
    args = mod.parse_args()

    assert args.inputs == [Path("clips/")]
    assert args.output == Path("out/final.mov")
    assert args.resolution == "720p"
    assert args.crf == 22
    assert args.preset == "fast"


@pytest.mark.parametrize(
    "bad_args",
    [
        ["mov_transform.py", "a.mov", "--resolution", "4k"],
        ["mov_transform.py", "a.mov", "--preset", "turbo"],
        ["mov_transform.py", "a.mov", "--crf", "not-an-int"],
    ],
)
def test_parse_args_rejects_invalid_values(
    monkeypatch: pytest.MonkeyPatch,
    bad_args: list[str],
) -> None:
    monkeypatch.setattr("sys.argv", bad_args)
    with pytest.raises(SystemExit) as exc:
        mod.parse_args()
    assert exc.value.code == 2


# --- mov_transform ---


def test_mov_transform_empty_inputs_raises(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="No .mov files provided"):
        mod.mov_transform([], tmp_path / "out.mov")


def test_mov_transform_source_uses_stream_copy_and_creates_parent_dir(
    tmp_path: Path,
    capture_ffmpeg: list[dict],
) -> None:
    clip1 = tmp_path / "clip1.mov"
    clip2 = tmp_path / "clip2.mov"
    clip1.touch()
    clip2.touch()
    out = tmp_path / "nested" / "dir" / "merged.mov"

    mod.mov_transform([clip1, clip2], out, resolution="source")

    assert len(capture_ffmpeg) == 1
    call = capture_ffmpeg[0]
    assert call["check"] is True
    assert "-c" in call["cmd"]
    idx = call["cmd"].index("-c")
    assert call["cmd"][idx + 1] == "copy"
    assert "-vf" not in call["cmd"]
    assert call["cmd"][-1] == str(out)
    assert f"file '{clip1.resolve().as_posix()}'" in call["list_content"]
    assert f"file '{clip2.resolve().as_posix()}'" in call["list_content"]


@pytest.mark.parametrize(
    "resolution,expected_height",
    [
        ("1080p", 1080),
        ("720p", 720),
        ("4K", 2160),
        ("540p", 540),
    ],
)
def test_mov_transform_resizes_with_crf_and_preset(
    tmp_path: Path,
    capture_ffmpeg: list[dict],
    resolution: str,
    expected_height: int,
) -> None:
    clip = tmp_path / "clip.mov"
    clip.touch()
    out = tmp_path / "out.mov"

    mod.mov_transform([clip], out, resolution=resolution, crf=21, preset="slow")

    cmd = capture_ffmpeg[0]["cmd"]
    vf = cmd[cmd.index("-vf") + 1]
    assert (
        f"scale=-2:{expected_height}:force_original_aspect_ratio=decrease,setsar=1"
        == vf
    )
    assert cmd[cmd.index("-c:v") + 1] == "libx264"
    assert cmd[cmd.index("-crf") + 1] == "21"
    assert cmd[cmd.index("-preset") + 1] == "slow"
    assert cmd[cmd.index("-pix_fmt") + 1] == "yuv420p"
    assert cmd[cmd.index("-movflags") + 1] == "+faststart"


def test_mov_transform_escapes_single_quotes_in_paths(
    tmp_path: Path,
    capture_ffmpeg: list[dict],
) -> None:
    tricky = tmp_path / "director's cut.mov"
    tricky.touch()
    out = tmp_path / "out.mov"

    mod.mov_transform([tricky], out)

    expected = tricky.resolve().as_posix().replace("'", "'\\''")
    assert f"file '{expected}'\n" in capture_ffmpeg[0]["list_content"]


def test_mov_transform_cleans_up_temp_file_on_ffmpeg_failure(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clip = tmp_path / "clip.mov"
    clip.touch()
    created_lists: list[Path] = []

    def failing_run(cmd: list[str], check: bool = False):
        list_path = Path(cmd[cmd.index("-i") + 1])
        created_lists.append(list_path)
        raise subprocess.CalledProcessError(returncode=1, cmd=cmd)

    monkeypatch.setattr(mod.subprocess, "run", failing_run)

    with pytest.raises(subprocess.CalledProcessError):
        mod.mov_transform([clip], tmp_path / "out.mov")

    assert len(created_lists) == 1
    assert not created_lists[0].exists()


# --- main ---


@pytest.mark.parametrize("bad_crf", [-1, 52])
def test_main_rejects_out_of_range_crf(
    monkeypatch: pytest.MonkeyPatch,
    bad_crf: int,
) -> None:
    monkeypatch.setattr(
        "sys.argv", ["mov_transform.py", "a.mov", "--crf", str(bad_crf)]
    )
    with pytest.raises(SystemExit, match="--crf must be between 0 and 51"):
        mod.main()


def test_main_end_to_end_with_mocked_ffmpeg(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capture_ffmpeg: list[dict],
) -> None:
    clip = tmp_path / "a.mov"
    clip.touch()
    out = tmp_path / "merged.mov"

    monkeypatch.setattr(
        "sys.argv",
        ["mov_transform.py", str(clip), "-o", str(out), "-r", "1080p", "--crf", "19"],
    )
    mod.main()

    assert len(capture_ffmpeg) == 1
    assert out.exists()


# --- optional real ffmpeg smoke test ---


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not installed")
def test_mov_transform_real_ffmpeg_no_resize(tmp_path: Path) -> None:
    src = tmp_path / "src.mov"
    out = tmp_path / "out_720p.mov"

    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=1280x720:rate=10:duration=0.5",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=0.5",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(src),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    mod.mov_transform([src, src], out, resolution="720p", crf=28, preset="ultrafast")

    assert out.exists()
    assert out.stat().st_size > 0


# --- Verify output resolution ---


@pytest.mark.skipif(
    shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None,
    reason="ffmpeg or ffprobe not installed",
)
def test_mov_transform_real_ffmpeg_resize(tmp_path: Path) -> None:
    """Extend the real-ffmpeg pytest test in test_merge_mov.py to verify output resolution and audio streams using ffprobe."""

    src_resolution = 2160
    src_width = 3840

    for out_resolution, out_width in HEIGHTS.items():
        src = tmp_path / "src.mov"
        out = tmp_path / f"out_{out_resolution}p.mov"

        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-f",
                "lavfi",
                "-i",
                f"testsrc=size={src_width}x{src_resolution}:rate=10:duration=0.5",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=0.5",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                str(src),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        mod.mov_transform(
            [src, src], out, resolution=f"{out_resolution}p", crf=28, preset="ultrafast"
        )

        assert out.exists()
        assert out.stat().st_size > 0

        probe = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_streams",
                "-of",
                "json",
                str(out),
            ],
            check=True,
            capture_output=True,
            text=True,
        )
        streams = json.loads(probe.stdout)["streams"]

        video_streams = [s for s in streams if s.get("codec_type") == "video"]
        audio_streams = [s for s in streams if s.get("codec_type") == "audio"]

        assert len(video_streams) == 1
        assert video_streams[0]["width"] == out_width
        assert video_streams[0]["height"] == out_resolution
        assert video_streams[0]["codec_name"] == "h264"

        assert len(audio_streams) == 1
        assert audio_streams[0]["codec_name"] == "aac"
        assert int(audio_streams[0]["channels"]) >= 1
