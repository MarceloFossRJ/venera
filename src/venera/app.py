import logging
from pathlib import Path

from textual import on
from textual.app import App, ComposeResult
from textual.containers import Horizontal, HorizontalScroll
from textual.events import Mount
from textual.widgets import Button, Footer, Header, SelectionList

from venera.file_helpers import get_current_path, get_file_list_id
from venera.logging_config import setup_logging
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
        for file in self.source_files_list:
            for item in selected_files_id:
                if int(file.id) == int(item):
                    selected_files.append((file.name, file.size_kbytes))

        logging.info(f"selected_files: {selected_files}")
        logging.info(f"selected_files_id: {selected_files_id}")
        data_table = self.query_one("#selected_list_data_table")
        data_table.clear()
        data_table.add_rows(selected_files)

    @on(Mount)
    @on(SelectionList.SelectedChanged)
    def update_target_filename_parameter(self) -> None:
        selected_files_id = self.query_one("#source_file_component").selected
        if selected_files_id:
            first_selected_file = selected_files_id[0]
            for file in self.source_files_list:
                if int(file.id) == int(first_selected_file):
                    target_filename = file.name
            self.query_one("#target-filename").value = target_filename

    @on(Button.Pressed, "#change_folder_btn")
    def open_folder_picker(self) -> None:
        def on_folder_chosen(folder: Path | None) -> None:
            if folder is not None:
                self.source_folder = folder
                self.source_files_list = list(get_file_list_id(folder))
                self.query_one(Source).set_files(self.source_files_list)
                self.update_selected_files_component()  # clear the table explicitly
                logger.debug("[FOLDER SELECT]: New folder selected: %s", folder)

        self.push_screen(FolderPicker(self.source_folder), on_folder_chosen)


def main() -> None:
    setup_logging()
    app = VeneraApp()
    app.run()
