import logging

from textual import on
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Input, Select

logger = logging.getLogger(__name__)


class Actions(Vertical):
    def compose(self) -> ComposeResult:
        with Horizontal(id="actions-buttons"):
            yield Button("Change Folder", id="change_folder_btn", variant="primary")
            yield Button("Process", variant="primary", id="process_btn")

            with Vertical(id="actions-parameters"):
                yield Input(placeholder="Filename")
                yield Select(
                    [("720p", "720p"), ("1080p", "1080p"), ("NoChange", "NoChange")],
                )

    @on(Select.Changed)
    def select_changed(self, event: Select.Changed) -> None:
        self.title = str(event.value)
