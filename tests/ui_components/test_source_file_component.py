from types import SimpleNamespace

import pytest
from textual.app import App, ComposeResult
from textual.widgets import SelectionList

from venera.ui_components.source_files_component import (
    Source,
)


class SourceTestApp(App[None]):
    def __init__(self, files, folder) -> None:
        super().__init__()
        self.files = files
        self.folder = folder

    def compose(self) -> ComposeResult:
        yield Source(self.files, self.folder)


@pytest.mark.asyncio
async def test_source_populates_selection_list() -> None:
    fake_files = [
        SimpleNamespace(id="1", name="clip_a.mov", size_kbytes=120),
        SimpleNamespace(id="2", name="clip_b.mov", size_kbytes=450),
    ]
    fake_dir = "/Users/person"
    app = SourceTestApp(fake_files, fake_dir)

    async with app.run_test() as pilot:
        await pilot.pause()

        selection_list = app.query_one("#source_file_component", SelectionList)
        assert str(selection_list.border_title) == f"Source folder: {fake_dir}"
        assert selection_list.option_count == 2
        assert selection_list.get_option_at_index(0).value == "1"
        assert selection_list.get_option_at_index(1).value == "2"
