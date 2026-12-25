import logging

from textual import on
from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widgets import Button, Input, Label, RadioButton, RadioSet, Select

logger = logging.getLogger(__name__)


class Actions(Vertical):
    def compose(self) -> ComposeResult:
        with Horizontal(id="actions"):
            with Vertical(id="actions-parameters-labels"):
                yield Label("Filename:", id="target-filename-label")
                yield Label("Resolution:", id="resolution-options-label")

            with Vertical(id="actions-parameters"):
                yield Input(placeholder="Filename", id="target-filename")
                with Horizontal(classes="resolution-inline-field"):
                    with RadioSet(id="resolution-options"):
                        yield RadioButton("1080p", value=True)
                        yield RadioButton("720p")
                        yield RadioButton("NoChange")

            with Horizontal(id="actions-buttons"):
                yield Button("Change Folder", id="change_folder_btn", variant="primary")
                yield Button("Run", variant="primary", id="run_btn")

    @on(Select.Changed)
    def select_changed(self, event: Select.Changed) -> None:
        self.title = str(event.value)
