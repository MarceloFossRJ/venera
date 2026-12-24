import logging

from textual.app import ComposeResult
from textual.containers import VerticalScroll
from textual.widgets import DataTable

logger = logging.getLogger(__name__)


class Selected(VerticalScroll):
    def compose(self) -> ComposeResult:
        yield DataTable(id="selected_list_data_table")

    def on_mount(self) -> None:
        table = self.query_one("#selected_list_data_table")
        table.border_title = "Selected files"
        table.zebra_stripes = True
        table.add_column("File name", width=55, key="file_name")
        table.add_column("File size", width=20, key="file_size")
        table.show_cursor = False
