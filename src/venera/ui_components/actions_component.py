import logging

from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.widgets import (
    Button,
    Checkbox,
    Input,
    Label,
    ProgressBar,
    RadioButton,
    RadioSet,
)

logger = logging.getLogger(__name__)


class Actions(Vertical):
    def compose(self) -> ComposeResult:
        with Horizontal(id="actions"):
            with Vertical(id="actions-parameters-labels"):
                yield Label("Filename:", id="target-filename-label")
                yield Label("Resolution:", id="target-resolution-label")

            with Vertical(id="actions-parameters"):
                yield Input(placeholder="Filename", id="target-filename")
                with Horizontal(classes="resolution-inline-field"):
                    with RadioSet(id="target-resolution"):
                        yield RadioButton("1080p", value=True)
                        yield RadioButton("720p")
                        yield RadioButton("540p")
                        yield RadioButton("source")

                    yield Checkbox("delete source?", id="delete-source-checkbox")
                yield ProgressBar(id="merge-progress", show_eta=False)

            with Horizontal(id="actions-buttons"):
                yield Button("Change Folder", id="change_folder_btn", variant="primary")
                yield Button("Run", variant="primary", id="run_btn")
