import logging
from pathlib import Path
from typing import Iterable

from textual.app import ComposeResult
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Button, DirectoryTree, Label

logger = logging.getLogger(__name__)


class FoldersOnlyTree(DirectoryTree):
    def filter_paths(self, paths: Iterable[Path]) -> Iterable[Path]:
        return [p for p in paths if p.is_dir()]


class FolderPicker(ModalScreen[Path | None]):
    def __init__(self, start_path: Path | None = None) -> None:
        super().__init__()
        self.selected_path: Path = (start_path or Path.home()).resolve()

    def compose(self) -> ComposeResult:
        with Vertical(id="picker-dialog"):
            with Horizontal(id="picker-header"):
                yield Label(f"Selected: {self.selected_path}", id="picker-label")
                yield Button("↑ Parent (..)", id="go-up")
            yield FoldersOnlyTree(self.selected_path, id="folder-tree")
            with Horizontal(id="picker-buttons"):
                yield Button("Cancel", id="bt-cancel-folder-select")
                yield Button("Select", variant="primary", id="bt-folder-select")

    def on_directory_tree_directory_selected(
        self, event: DirectoryTree.DirectorySelected
    ) -> None:
        self.selected_path = event.path
        self.query_one("#picker-label", Label).update(f"Selected: {event.path}")

    def on_button_pressed(self, event: Button.Pressed) -> None:
        if event.button.id == "go-up":
            tree = self.query_one("#folder-tree", FoldersOnlyTree)
            parent = Path(tree.path).parent
            tree.path = parent
            self.selected_path = parent
            self.query_one("#picker-label", Label).update(f"Selected: {parent}")
        elif event.button.id == "bt-folder-select":
            self.dismiss(self.selected_path)
        else:
            self.dismiss(None)
