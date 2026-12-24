from textual.app import App, ComposeResult
from textual.widgets import DataTable

from venera.ui_components.selected_files_component import Selected


class SelectedHostApp(App[None]):
    def compose(self) -> ComposeResult:
        yield Selected()


async def test_selected_mounts_datatable_with_columns_and_zebra_stripes() -> None:
    app = SelectedHostApp()

    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()

        selected = app.query_one(Selected)
        table = selected.query_one("#selected_list_data_table", DataTable)

        assert table.zebra_stripes is True
        assert table.row_count == 0
        labels = [str(col.label) for col in table.columns.values()]
        assert labels == ["File name", "File size"]


async def test_selected_datatable_accepts_rows() -> None:
    app = SelectedHostApp()

    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()

        table = app.query_one("#selected_list_data_table", DataTable)
        table.add_row("clip_01.mov", "128 KB", key="clip_01")
        table.add_row("clip_02.mov", "512 KB", key="clip_02")
        await pilot.pause()

        assert table.row_count == 2
        assert list(table.get_row("clip_01")) == ["clip_01.mov", "128 KB"]


async def test_selected_datatable_clear_resets_rows_but_keeps_columns() -> None:
    app = SelectedHostApp()

    async with app.run_test(size=(100, 30)) as pilot:
        await pilot.pause()

        table = app.query_one("#selected_list_data_table", DataTable)
        table.add_row("clip_01.mov", "128 KB")
        table.clear()
        await pilot.pause()

        assert table.row_count == 0
        labels = [str(col.label) for col in table.columns.values()]
        assert labels == ["File name", "File size"]
