import logging
from pathlib import Path

from textual import on
from textual.app import App, ComposeResult
from textual.containers import Horizontal, HorizontalScroll, Vertical, VerticalScroll
from textual.widgets import Button, DataTable, Footer, Header, Input, Select

from venera.file_helpers import get_current_path, get_file_list_id
from venera.logging_config import setup_logging
from venera.ui_components.folder_modal_component import FolderPicker
from venera.ui_components.source_files_component import Source

logger = logging.getLogger(__name__)


class Selected(VerticalScroll):
    def compose(self) -> ComposeResult:
        yield DataTable(id="selected_list_data_table")

    def on_mount(self) -> None:
        table = self.query_one("#selected_list_data_table")
        table.zebra_stripes = True
        table.add_columns("file name", "file size")


class Actions(Vertical):
    def compose(self) -> ComposeResult:
        with Horizontal(id="actions-vertical"):
            yield Button("Change Folder", id="change_folder_btn", variant="primary")
            yield Button("Process", variant="primary", id="process_btn")


class Parameters(Vertical):
    def compose(self) -> ComposeResult:
        yield Input(placeholder="Filename")
        yield Select(
            [("720p", "720p"), ("1080p", "1080p"), ("NoChange", "NoChange")],
        )
        # yield Input(placeholder="Resolution")

    @on(Select.Changed)
    def select_changed(self, event: Select.Changed) -> None:
        self.title = str(event.value)


class VeneraApp(App[None]):
    def __init__(self):
        super().__init__()
        self.current_path = get_current_path()
        self.source_files_list = list(get_file_list_id(self.current_path))

    BINDINGS = [("q", "quit", "Quit")]
    CSS_PATH = "venera.tcss"
    NUM_BOXES = 2

    def compose(self) -> ComposeResult:
        yield Header(show_clock=True)
        with HorizontalScroll():
            yield Source(self.source_files_list)
            yield Selected()
        with Horizontal(id="lower-horizontal"):
            yield Actions()
            yield Parameters()
        yield Footer()

    @on(Button.Pressed, "#change_folder_btn")
    def open_folder_picker(self) -> None:
        def on_folder_chosen(folder: Path | None) -> None:
            if folder is not None:
                self.current_path = folder
                # Refresh your source file list / UI here
                self.source_files_list = list(get_file_list_id(self.current_path))

        self.push_screen(FolderPicker(self.current_path), on_folder_chosen)


def main() -> None:
    setup_logging()
    app = VeneraApp()
    app.run()
