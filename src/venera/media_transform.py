import argparse
import asyncio
import logging
import subprocess
import tempfile
from asyncio.subprocess import PIPE
from collections.abc import Callable
from pathlib import Path
from typing import Literal

logger = logging.getLogger(__name__)

TargetRes = Literal["source", "1080p", "720p", "4K", "540p"]

HEIGHTS: dict[str, int] = {
    "1080p": 1080,
    "720p": 720,
    "4K": 2160,
    "540p": 540,
}


def write_temp_file_list(files: list[Path]) -> Path:
    if not files:
        raise ValueError("No .mov files provided.")

    with tempfile.NamedTemporaryFile(
        "w", suffix=".txt", delete=False, encoding="utf-8"
    ) as f:
        temp_file_path = Path(f.name)
        for p in files:
            safe_path = p.resolve().as_posix().replace("'", "'\\''")
            f.write(f"file '{safe_path}'\n")
    return temp_file_path


def mov_transform_command(
    list_path: Path, output_path: Path, resolution, crf=18, preset="medium"
) -> list[str]:

    cmd = [
        "ffmpeg",
        "-n",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(list_path),
    ]

    if resolution == "source":
        cmd += ["-c", "copy"]
    else:
        target_h = HEIGHTS[resolution]
        vf = f"scale=-2:{target_h}:force_original_aspect_ratio=decrease,setsar=1"
        cmd += [
            "-vf",
            vf,
            "-c:v",
            "libx264",
            "-crf",
            str(crf),
            "-preset",
            preset,
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
        ]

    cmd.append(str(output_path))
    return cmd


def parse_progress_line(line: str) -> float | None:
    """
    Return elapsed seconds for an out_time_us line, else None.
    FFMPEG STDOUT:
        frame=240
        out_time_us=8000000
        out_time=00:00:08.000000
        progress=continue
    """
    key, _, value = line.strip().partition("=")
    if key != "out_time_us" or not value.isdigit():
        return None
    return int(value) / 1_000_000


async def probe_duration(path: Path) -> float | None:
    # ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 clip.mov
    # → 12.345000
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(path),
    ]

    proc = await asyncio.create_subprocess_exec(*cmd, stdout=PIPE, stderr=PIPE)
    out, _ = await proc.communicate()
    if proc.returncode != 0:
        return None
    try:
        return float(out.decode().strip())
    except ValueError:
        return None


async def total_files_duration(files: list[Path]) -> float | None:
    if not files:
        raise ValueError("No .mov files provided.")
    total = 0.0
    for file in files:
        duration = await probe_duration(file)
        if duration is None:
            return None
        total += duration
    return total


async def mov_transform_async(
    files,
    output_path,
    resolution="source",
    on_progress: Callable[[float, float | None], None] = lambda done, total: None,
    crf=18,
    preset="medium",
) -> None:
    if not files:
        raise ValueError("No .mov files provided.")

    output_path.parent.mkdir(parents=True, exist_ok=True)

    total = await total_files_duration(files)

    list_path = write_temp_file_list(files)
    cmd = mov_transform_command(list_path, output_path, resolution, crf, preset)
    cmd[1:1] = ["-progress", "pipe:1", "-nostats", "-loglevel", "error"]
    try:
        proc = await asyncio.create_subprocess_exec(*cmd, stdout=PIPE, stderr=PIPE)
        stderr_task = asyncio.create_task(
            proc.stderr.read()
        )  # drain stderr concurrently
        try:
            async for raw in proc.stdout:
                seconds = parse_progress_line(raw.decode())
                if seconds is not None:
                    on_progress(seconds, total)
            returncode = await proc.wait()
            stderr = await stderr_task
        except asyncio.CancelledError:
            proc.terminate()
            await proc.wait()
            output_path.unlink(missing_ok=True)
            raise
        if returncode != 0:
            raise subprocess.CalledProcessError(returncode, cmd, stderr=stderr)
    finally:
        list_path.unlink(missing_ok=True)


def mov_transform(
    mov_files: list[Path],
    output_path: Path,
    resolution: TargetRes = "source",
    crf: int = 18,
    preset: str = "medium",
) -> None:
    if not mov_files:
        raise ValueError("No .mov files provided.")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temp_file_path = write_temp_file_list(mov_files)
    try:
        cmd = mov_transform_command(
            temp_file_path, output_path, resolution, crf, preset
        )
        subprocess.run(cmd, check=True)
    finally:
        temp_file_path.unlink(missing_ok=True)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Merge .mov files with FFmpeg (lossless copy or resized H.264)."
    )
    parser.add_argument(
        "inputs",
        nargs="+",
        type=Path,
        help="Input .mov files (or a directory containing .mov files).",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=Path("merged.mov"),
        help="Output .mov path (default: merged.mov).",
    )
    parser.add_argument(
        "-r",
        "--resolution",
        choices=["source", "1080p", "720p", "4K", "540p"],
        default="source",
        help="Target resolution: source (lossless copy), 1080p, or 720p (default: source).",
    )
    parser.add_argument(
        "--crf",
        type=int,
        default=18,
        help="H.264 quality factor when resizing, lower is higher quality (default: 18).",
    )
    parser.add_argument(
        "--preset",
        default="medium",
        choices=[
            "ultrafast",
            "superfast",
            "veryfast",
            "faster",
            "fast",
            "medium",
            "slow",
            "slower",
            "veryslow",
        ],
        help="x264 encoding speed/compression preset (default: medium).",
    )
    return parser.parse_args()


def collect_inputs(raw_inputs: list[Path]) -> list[Path]:
    files: list[Path] = []
    for item in raw_inputs:
        if item.is_dir():
            files.extend(sorted(item.glob("*.mov")))
        else:
            files.append(item)
    return files


def main() -> None:
    args = parse_args()
    if not 0 <= args.crf <= 51:
        raise SystemExit("--crf must be between 0 and 51.")

    mov_files = collect_inputs(args.inputs)
    mov_transform(
        mov_files=mov_files,
        output_path=args.output,
        resolution=args.resolution,
        crf=args.crf,
        preset=args.preset,
    )


if __name__ == "__main__":
    main()

# Lossless merge from a folder
# python merge_mov.py clips/ --output merged_source.mov

# Merge explicit files and scale to 1080p
# python merge_mov.py a.mov b.mov c.mov --resolution 1080p --output merged_1080p.mov --crf 20

# Merge to 720p with faster encoding
# python merge_mov.py clips/ --resolution 720p --crf 22 --preset fast -o out/merged_720p.mov
