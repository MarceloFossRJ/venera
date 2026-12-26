import logging
import subprocess
from dataclasses import dataclass, field
from pathlib import Path

from textual import on, work
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, HorizontalScroll
from textual.events import Mount
from textual.widgets import (
    Button,
    Checkbox,
    DataTable,
    Footer,
    Header,
    Input,
    ProgressBar,
    RadioSet,
    SelectionList,
)
from textual.worker import Worker, WorkerState

from venera.file_helpers import (
    MediaFile,
    append_suffix_to_stem,
    get_current_path,
    get_file_list_id,
    send_to_trash_files,
)
from venera.logging_config import setup_logging
from venera.media_transform import mov_transform_async
from venera.ui_components.actions_component import Actions
from venera.ui_components.folder_modal_component import FolderPicker
from venera.ui_components.selected_files_component import Selected
from venera.ui_components.source_files_component import Source

logger = logging.getLogger(__name__)


@dataclass
class MergeResult:
    trashed: list[Path] = field(default_factory=list)
    not_trashed: list[Path] = field(default_factory=list)


class VeneraApp(App[None]):
    def __init__(self):
        super().__init__()
        self.source_folder = get_current_path()
        self.source_files_list = list(get_file_list_id(self.source_folder))
        self.selected_files_list = []
        self.selected_files_full_path_list = []
        self.merging = False

    BINDINGS = [
        Binding("f", "change_folder", "Change folder"),
        Binding("r", "run", "Run"),
        Binding("q", "quit", "Quit"),
    ]
    CSS_PATH = "venera.tcss"
    _MERGE_LOCKED = (
        "#run_btn",
        "#change_folder_btn",
        "#source_file_component",
        "#target-filename",
        "#target-resolution",
        "#delete-source-checkbox",
    )

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        with HorizontalScroll():
            yield Source(self.source_files_list, self.source_folder)
            yield Selected()
        with Horizontal(id="lower-horizontal"):
            yield Actions()
        yield Footer()

    def on_mount(self) -> None:
        self.query_one("#source_file_component", SelectionList).focus()

    def action_change_folder(self) -> None:
        self.open_folder_picker()

    def action_run(self) -> None:
        self.run_merge()

    def check_action(self, action: str, parameters: tuple[object, ...]) -> bool | None:
        if action in ("run", "change_folder") and self.merging:
            return None
        return True

    def _selected_media_files(self) -> list[MediaFile]:
        """Selected files, in the order the user ticked them."""
        selected_ids = self.query_one("#source_file_component", SelectionList).selected
        files_by_id = {f.id: f for f in self.source_files_list}
        return [files_by_id[i] for i in selected_ids if i in files_by_id]

    # Populates the selected files table with the selected files in the source file component
    @on(Mount)
    @on(SelectionList.SelectedChanged)
    def update_selected_files_component(self) -> None:
        selected = self._selected_media_files()
        rows = [(f.name, f.size_kbytes) for f in selected]
        data_table = self.query_one("#selected_list_data_table", DataTable)
        data_table.clear()
        data_table.add_rows(rows)
        self.selected_files_list = rows
        self.selected_files_full_path_list = [
            Path(self.source_folder) / f.name for f in selected
        ]

    @on(Mount)
    @on(SelectionList.SelectedChanged)
    def update_target_filename_parameter(self) -> None:
        selected = self._selected_media_files()
        if selected:
            self.query_one("#target-filename", Input).value = append_suffix_to_stem(
                selected[0].name
            )

    @on(Button.Pressed, "#change_folder_btn")
    def open_folder_picker(self) -> None:
        def on_folder_chosen(folder: Path | None) -> None:
            if folder is not None:
                self.source_folder = folder
                self.source_files_list = list(get_file_list_id(folder))
                self.query_one(Source).set_files(self.source_files_list)
                self.update_selected_files_component()  # clear the table explicitly
                logger.info("[FOLDER SELECT]: New folder selected: %s", folder)

        self.push_screen(FolderPicker(self.source_folder), on_folder_chosen)

    @on(Button.Pressed, "#run_btn")
    def run_merge(self) -> None:
        logger.info("[RUN BUTTON]: Button pressed")
        target_filename = self.query_one("#target-filename").value.strip()

        radio_set = self.query_one("#target-resolution", RadioSet)
        selected_radio = radio_set.pressed_button
        target_resolution = str(selected_radio.label)

        if target_filename == "":
            self.notify(
                "Target filename is blank, please input the merged desired name",
                severity="warning",
            )
        else:
            files_full_path = self.selected_files_full_path_list
            target_folder = Path(self.source_folder) / target_filename

            if not files_full_path:
                self.notify(
                    "No selected files to merge",
                    title="Run Error",
                    severity="error",
                    timeout=8,
                )
            elif target_folder.exists():
                self.notify(
                    "Target file already exists, please choose another name",
                    severity="warning",
                )
            else:
                self.merging = True
                self._set_inputs_enabled(False)
                self.refresh_bindings()
                bar = self.query_one("#merge-progress", ProgressBar)
                bar.update(total=None, progress=0)
                bar.add_class("running")
                delete_sources = self.query_one(
                    "#delete-source-checkbox", Checkbox
                ).value
                self.merge_in_background(
                    files_full_path, target_folder, target_resolution, delete_sources
                )

    @work(exclusive=True, exit_on_error=False, group="merge")
    async def merge_in_background(
        self,
        files: list[Path],
        output_path: Path,
        resolution: str,
        delete_sources: bool,
    ) -> MergeResult:
        await mov_transform_async(
            files, output_path, resolution, on_progress=self._on_merge_progress
        )
        if not delete_sources:
            return MergeResult()
        not_trashed = send_to_trash_files(files)
        trashed = [f for f in files if f not in not_trashed]
        return MergeResult(trashed=trashed, not_trashed=not_trashed)

    def _on_merge_progress(self, done: float, total: float | None) -> None:
        self.query_one("#merge-progress", ProgressBar).update(
            total=total, progress=done
        )

    @staticmethod
    def _merge_error_message(error: BaseException | None) -> str:
        """Short, user-facing text for a failed merge; full details go to the log."""
        if isinstance(error, subprocess.CalledProcessError):
            message = f"ffmpeg exited with code {error.returncode}"
            stderr = error.stderr or b""
            if isinstance(stderr, bytes):
                stderr = stderr.decode(errors="replace")
            last_line = next(
                (
                    line.strip()
                    for line in reversed(stderr.splitlines())
                    if line.strip()
                ),
                "",
            )
            return f"{message}: {last_line[:120]}" if last_line else message
        if isinstance(error, FileNotFoundError):
            return f"Not found: {error.filename or error}"
        return str(error)

    @staticmethod
    def _merge_success_message(result: MergeResult | None) -> tuple[str, str]:
        """(message, severity) for a finished merge."""
        if result is None or not (result.trashed or result.not_trashed):
            return "Merge finished", "information"

        def files(n: int) -> str:
            return f"{n} file" if n == 1 else f"{n} files"

        if not result.not_trashed:
            return (
                f"Merge finished, {files(len(result.trashed))} moved to Trash",
                "information",
            )
        names = ", ".join(p.name for p in result.not_trashed[:3])
        more = "…" if len(result.not_trashed) > 3 else ""
        return (
            f"Merge finished, but {files(len(result.not_trashed))} "
            f"couldn't be moved to Trash: {names}{more}",
            "warning",
        )

    def on_worker_state_changed(self, event: Worker.StateChanged) -> None:
        if event.worker.group != "merge":
            return
        if event.state == WorkerState.SUCCESS:
            message, severity = self._merge_success_message(event.worker.result)
            self.notify(message, severity=severity)
        elif event.state == WorkerState.ERROR:
            logger.error("merge failed", exc_info=event.worker.error)
            self.notify(
                self._merge_error_message(event.worker.error),
                title="Merge failed",
                severity="error",
            )
        if event.state in (
            WorkerState.SUCCESS,
            WorkerState.ERROR,
            WorkerState.CANCELLED,
        ):
            self.merging = False
            self._set_inputs_enabled(True)
            self.refresh_bindings()
            self.query_one("#merge-progress", ProgressBar).remove_class("running")
            self.query_one("#source_file_component", SelectionList).focus()

    def _set_inputs_enabled(self, enabled: bool) -> None:
        for selector in self._MERGE_LOCKED:
            self.query_one(selector).disabled = not enabled


def main() -> None:
    setup_logging()
    app = VeneraApp()
    app.run()
