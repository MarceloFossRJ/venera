import logging
from pathlib import Path


def setup_logging(level: int = logging.INFO, log_file: Path | None = None) -> None:
    log_path = log_file or Path.home() / ".local" / "state" / "venera" / "venera.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)

    package_logger = logging.getLogger("venera")
    package_logger.setLevel(level)

    if package_logger.handlers:
        return  # avoid duplicate handlers if called twice

    handler = logging.FileHandler(log_path, encoding="utf-8")
    handler.setFormatter(
        logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
    )
    package_logger.addHandler(handler)
