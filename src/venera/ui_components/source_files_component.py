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

    def on_mount(self) -> None:
        # get file file list from the current dir: the default approach
        self.query_one(SelectionList).border_title = "Source folder"
        for file in self.source_file_list:
            self.query_one(SelectionList).add_option(
                Selection(f"{file.name:_<50} {file.size_kbytes}Kb", file.id)
            )
