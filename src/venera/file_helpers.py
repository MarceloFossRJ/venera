import logging
import math
import mimetypes
import os
from pathlib import Path

from send2trash import send2trash

logger = logging.getLogger(__name__)

mimetypes.init()


# simple detection if it a file is a media one
def is_media_file(file_name: str) -> bool:
    mime_start = mimetypes.guess_type(file_name)[0]

    if mime_start is not None:
        mime_start = mime_start.split("/")[0]

        if mime_start in ["audio", "video", "image"]:
            return True
    return False


# append a specifi suffx toa file
def append_suffix_to_stem(filename: str, suffix: str = "_merged") -> str:
    path = Path(filename)
    if not path.suffix:
        return f"{filename}{suffix}"
    return str(path.with_stem(f"{path.stem}{suffix}"))


# Get current dir
def get_current_path(folder: str = None):
    if folder is None:
        folder = os.getcwd()

    folder = Path(folder)
    if folder.is_dir():
        return folder
    else:
        raise NotADirectoryError(f"{folder} is not a directory")


# Get File list
def get_file_list(folder: str = None) -> list[Path]:
    basepath = get_current_path(folder)
    files_in_path = [
        item
        for item in basepath.iterdir()
        if item.is_file() and is_media_file(item.name)
    ]
    return files_in_path


# Generate a flie list object with a hash as unique id
def get_file_list_id(folder: str = None) -> list[MediaFile]:
    basepath = get_current_path(folder)
    files_in_path = (
        MediaFile(item.name, hash(item.name), basepath, item)
        for item in basepath.iterdir()
        if item.is_file() and is_media_file(item.name)
    )
    return files_in_path


class MediaFile:
    def __init__(self, name: str, id: int, file_path: Path, file):
        self.name = name
        self.id = id
        self.file = file
        self.file_path = file_path
        file_metadata = get_file_metadata(file_path, file.name)
        self.size_kbytes = file_metadata["size_kbytes"]


# get file metadata
def get_file_metadata(base_dir: str, file_name: str) -> dict[str, str]:
    file_metadata = {}
    base_file_with_path = Path(os.path.join(base_dir, file_name))
    file_size_bytes = base_file_with_path.stat().st_size
    try:
        file_metadata["size_kbytes"] = round_up((int(file_size_bytes) / 1024), 2)
    except ValueError as err:
        return f"get_file_metadata: '{err}'"
    except TypeError as err:
        return f"get_file_metadata: '{err}'"

    return file_metadata


def round_up(num: float, decimals: int = 0) -> float:
    multiplier = 10**decimals
    return math.ceil(num * multiplier) / multiplier


def send_to_trash_files(files: list[Path]) -> list[Path]:
    """Move media files to the Trash; return the ones that were not trashed."""
    not_trashed = []
    for file in files:
        if not file.is_file() or not is_media_file(file):
            not_trashed.append(file)
            continue
        try:
            send2trash(file)
        except OSError:
            logger.exception("Could not move %s to Trash", file)
            not_trashed.append(file)
    return not_trashed


if __name__ == "__main__":
    path = get_current_path()

    print("----- getFileList -----")
    raw_file_list = get_file_list(path)
    for file in raw_file_list:
        file_size = get_file_metadata(path, file.name)
        print(f"{file.name} is {file_size['size_kbytes']} bytes")

    print("----- getFileListId -----")
    raw_file_list_id = get_file_list_id(path)
    for file in raw_file_list_id:
        print(f"{file.name} is {file.size_kbytes} Kbytes")
