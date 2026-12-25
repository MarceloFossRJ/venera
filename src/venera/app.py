import logging
from pathlib import Path

from textual import on, work
from textual.app import App, ComposeResult
from textual.containers import Horizontal, HorizontalScroll
from textual.events import Mount
from textual.widgets import Button, Footer, Header, ProgressBar, RadioSet, SelectionList
from textual.worker import Worker, WorkerState

from venera.file_helpers import (
    append_suffix_to_stem,
    get_current_path,
    get_file_list_id,
)
from venera.logging_config import setup_logging
from venera.media_transform import mov_transform_async
from venera.ui_components.actions_component import Actions
from venera.ui_components.folder_modal_component import FolderPicker
from venera.ui_components.selected_files_component import Selected
from venera.ui_components.source_files_component import Source

logger = logging.getLogger(__name__)


class VeneraApp(App[None]):
    def __init__(self):
        super().__init__()
        self.source_folder = get_current_path()
        self.source_files_list = list(get_file_list_id(self.source_folder))
        self.selected_files_list = []
        self.selected_files_full_path_list = []
        logger.debug("New VENERA session starting!")

    BINDINGS = [("q", "quit", "Quit")]
    CSS_PATH = "venera.tcss"
    NUM_BOXES = 2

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

    # Populates the selected files table with the selected files in the source file component
    @on(Mount)
    @on(SelectionList.SelectedChanged)
    def update_selected_files_component(self) -> None:
        selected_files_id = self.query_one("#source_file_component").selected
        selected_files = []
        selected_files_full_path = []

        for file in self.source_files_list:
            for item in selected_files_id:
                if int(file.id) == int(item):
                    selected_files.append((file.name, file.size_kbytes))
                    source_path = Path(self.source_folder) / file.name
                    selected_files_full_path.append(source_path)

        logger.info(f"selected_files: {selected_files}")
        logger.info(f"selected_files_id: {selected_files_id}")
        data_table = self.query_one("#selected_list_data_table")
        data_table.clear()
        data_table.add_rows(selected_files)
        self.selected_files_list = selected_files
        self.selected_files_full_path_list = selected_files_full_path

    @on(Mount)
    @on(SelectionList.SelectedChanged)
    def update_target_filename_parameter(self) -> None:
        selected_files_id = self.query_one("#source_file_component").selected
        if not selected_files_id:
            return
        files_by_id = {f.id: f for f in self.source_files_list}
        first_file = files_by_id.get(selected_files_id[0])
        if first_file is not None:
            self.query_one("#target-filename").value = append_suffix_to_stem(
                first_file.name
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
            logger.info("[RUN BUTTON]: files_full_path: %s", files_full_path)
            logger.info("[RUN BUTTON]: target_folder: %s", target_folder)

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
                # mov_transform(files_full_path, target_folder, target_resolution)
                self.query_one("#run_btn", Button).disabled = True
                bar = self.query_one("#merge-progress", ProgressBar)
                bar.update(total=None, progress=0)
                bar.add_class("running")
                self.merge_in_background(
                    files_full_path, target_folder, target_resolution
                )

    @work(exclusive=True, exit_on_error=False, group="merge")
    async def merge_in_background(self, files, output_path, resolution) -> None:
        await mov_transform_async(
            files, output_path, resolution, on_progress=self._on_merge_progress
        )

    def _on_merge_progress(self, done: float, total: float | None) -> None:
        self.query_one("#merge-progress", ProgressBar).update(
            total=total, progress=done
        )

    def on_worker_state_changed(self, event: Worker.StateChanged) -> None:
        if event.worker.group != "merge":
            return
        if event.state == WorkerState.SUCCESS:
            self.notify("Merge finished")
        elif event.state == WorkerState.ERROR:
            logger.error("merge failed", exc_info=event.worker.error)
            self.notify(
                f"Files merge failed: {event.worker.error}",
                title="Run Error",
                severity="error",
            )
        if event.state in (
            WorkerState.SUCCESS,
            WorkerState.ERROR,
            WorkerState.CANCELLED,
        ):
            self.query_one("#run_btn", Button).disabled = False
            self.query_one("#merge-progress", ProgressBar).remove_class("running")


def main() -> None:
    setup_logging()
    app = VeneraApp()
    app.run()
