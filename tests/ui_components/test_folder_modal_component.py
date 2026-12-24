from pathlib import Path

from textual.app import App, ComposeResult
from textual.widgets import DirectoryTree, Label

from venera.ui_components.folder_modal_component import FolderPicker, FoldersOnlyTree


class FolderPickerHostApp(App[None]):
    def __init__(self, start_path: Path | None = None) -> None:
        super().__init__()
        self.start_path = start_path
        self.result: Path | None = None
        self.dismissed = False

    def compose(self) -> ComposeResult:
        yield Label("Host")

    def on_mount(self) -> None:
        self.push_screen(FolderPicker(self.start_path), self._on_dismiss)

    def _on_dismiss(self, result: Path | None) -> None:
        self.dismissed = True
        self.result = result


def test_folders_only_tree_filters_out_files(tmp_path: Path) -> None:
    sub_dir = tmp_path / "clips"
    sub_dir.mkdir()
    file_path = tmp_path / "video.mov"
    file_path.write_text("stub", encoding="utf-8")

    tree = FoldersOnlyTree(tmp_path)
    filtered = list(tree.filter_paths([sub_dir, file_path]))

    assert filtered == [sub_dir]


async def test_folder_picker_initial_state(tmp_path: Path) -> None:
    start = tmp_path / "project"
    start.mkdir()
    app = FolderPickerHostApp(start_path=start)

    async with app.run_test() as pilot:
        await pilot.pause()

        screen = app.screen
        assert isinstance(screen, FolderPicker)
        assert screen.selected_path == start.resolve()
        label = screen.query_one("#picker-label", Label)
        assert str(label.content) == f"Selected: {start.resolve()}"


async def test_folder_picker_directory_selected_updates_label(tmp_path: Path) -> None:
    target = tmp_path / "exports"
    target.mkdir()
    app = FolderPickerHostApp(start_path=tmp_path)

    async with app.run_test() as pilot:
        await pilot.pause()

        screen = app.screen
        assert isinstance(screen, FolderPicker)
        tree = screen.query_one("#folder-tree", FoldersOnlyTree)
        screen.post_message(DirectoryTree.DirectorySelected(tree, target))
        await pilot.pause()

        assert screen.selected_path == target
        label = screen.query_one("#picker-label", Label)
        assert str(label.content) == f"Selected: {target}"


async def test_folder_picker_go_up_navigates_to_parent(tmp_path: Path) -> None:
    child = tmp_path / "nested"
    child.mkdir()
    app = FolderPickerHostApp(start_path=child)

    async with app.run_test(size=(160, 35)) as pilot:
        await pilot.pause()

        screen = app.screen
        assert isinstance(screen, FolderPicker)
        await pilot.click("#go-up")
        await pilot.pause()

        tree = screen.query_one("#folder-tree", FoldersOnlyTree)
        assert Path(tree.path) == tmp_path.resolve()
        assert screen.selected_path == tmp_path.resolve()
        label = screen.query_one("#picker-label", Label)
        assert str(label.content) == f"Selected: {tmp_path.resolve()}"


async def test_folder_picker_cancel_dismisses_with_none(tmp_path: Path) -> None:
    app = FolderPickerHostApp(start_path=tmp_path)

    async with app.run_test(size=(160, 35)) as pilot:
        await pilot.pause()

        await pilot.click("#bt-cancel-folder-select")
        await pilot.pause()

        assert not isinstance(app.screen, FolderPicker)
        assert len(app.screen.query("#bt-cancel-folder-select")) == 0

    assert app.dismissed is True
    assert app.result is None


async def test_folder_picker_real_tree_node_selection_and_select_dismissal(
    tmp_path: Path,
) -> None:
    target_dir = tmp_path / "renders"
    target_dir.mkdir()
    (tmp_path / "ignore.mov").write_text("stub", encoding="utf-8")

    app = FolderPickerHostApp(start_path=tmp_path)

    async with app.run_test(size=(160, 35)) as pilot:
        await pilot.pause(0.2)

        screen = app.screen
        assert isinstance(screen, FolderPicker)

        tree = screen.query_one("#folder-tree", FoldersOnlyTree)
        tree.focus()
        await pilot.pause()

        target_node = next(
            (
                node
                for node in _iter_tree_nodes(tree.root)
                if node.data is not None
                and Path(node.data.path) == target_dir.resolve()
            ),
            None,
        )
        assert target_node is not None, (
            "Expected FoldersOnlyTree to contain target directory"
        )

        tree.select_node(target_node)
        tree.cursor_line = target_node.line
        await pilot.press("enter")
        await pilot.pause(0.1)

        assert screen.selected_path == target_dir.resolve()
        label = screen.query_one("#picker-label", Label)
        assert f"Selected: {target_dir.resolve()}" in str(label.content)

        await pilot.click("#bt-folder-select")
        await pilot.pause()

        assert not isinstance(app.screen, FolderPicker)

    assert app.dismissed is True
    assert app.result == target_dir.resolve()


async def test_folder_picker_select_dismisses_with_path(tmp_path: Path) -> None:
    target = tmp_path / "selected_dir"
    target.mkdir()
    app = FolderPickerHostApp(start_path=tmp_path)

    async with app.run_test() as pilot:
        await pilot.pause()

        screen = app.screen
        assert isinstance(screen, FolderPicker)
        screen.selected_path = target
        await pilot.click("#bt-folder-select")
        await pilot.pause()

    assert app.dismissed is True
    assert app.result == target


def _iter_tree_nodes(node):
    yield node
    for child in node.children:
        yield from _iter_tree_nodes(child)
