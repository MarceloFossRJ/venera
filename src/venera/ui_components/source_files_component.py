import logging

from textual.app import ComposeResult
from textual.containers import VerticalScroll
from textual.widgets import SelectionList
from textual.widgets.selection_list import Selection

logger = logging.getLogger(__name__)


class Source(VerticalScroll):
    def __init__(self, source_file_list) -> None:
        super().__init__()
        self.source_file_list = source_file_list

    def compose(self) -> ComposeResult:
        yield SelectionList[str](
            id="source_file_component",
        )

    def set_files(self, files) -> None:
        self.source_file_list = files
        self._populate()

    def _populate(self) -> None:
        selection_list = self.query_one(SelectionList)
        selection_list.clear_options()
        selection_list.add_options(
            Selection(f"{f.name:_<50} {f.size_kbytes}Kb", f.id)
            for f in self.source_file_list
        )

    def on_mount(self) -> None:
        # get file file list from the current dir: the default approach
        self.query_one(SelectionList).border_title = "Source folder"
        self._populate()
