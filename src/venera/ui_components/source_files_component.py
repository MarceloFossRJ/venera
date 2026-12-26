import logging

from textual.app import ComposeResult
from textual.containers import VerticalScroll
from textual.widgets import SelectionList
from textual.widgets.selection_list import Selection

logger = logging.getLogger(__name__)


class Source(VerticalScroll):
    def __init__(self, source_file_list, source_folder) -> None:
        super().__init__()
        self.source_file_list = source_file_list
        self.source_folder = source_folder

    def compose(self) -> ComposeResult:
        yield SelectionList[str](
            id="source_file_component",
        )

    def set_files(self, files, source_folder) -> None:
        self.source_file_list = files
        self.source_folder = source_folder
        self._update_title()
        self._populate()

    def _update_title(self) -> None:
        self.query_one(
            SelectionList
        ).border_title = f"Source folder: {self.source_folder}"

    def _populate(self) -> None:
        selection_list = self.query_one(SelectionList)
        selection_list.clear_options()
        selection_list.add_options(
            Selection(f"{f.name:_<50} {f.size_kbytes}Kb", f.id)
            for f in self.source_file_list
        )

    def on_mount(self) -> None:
        # get file file list from the current dir: the default approach
        self._update_title()
        self._populate()
