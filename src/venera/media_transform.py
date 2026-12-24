import argparse
import logging
import subprocess
import tempfile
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

    with tempfile.NamedTemporaryFile(
        "w", suffix=".txt", delete=False, encoding="utf-8"
    ) as f:
        list_path = Path(f.name)
        for p in mov_files:
            safe_path = p.resolve().as_posix().replace("'", "'\\''")
            f.write(f"file '{safe_path}'\n")

    try:
        cmd = [
            "ffmpeg",
            "-y",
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
        subprocess.run(cmd, check=True)
    finally:
        list_path.unlink(missing_ok=True)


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
        choices=["source", "1080p", "720p", "4K", "540"],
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
