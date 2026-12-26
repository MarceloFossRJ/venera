from textual.app import App, ComposeResult
from textual.widgets import Button, Input, Label, ProgressBar, RadioButton, RadioSet

from venera.media_transform import HEIGHTS
from venera.ui_components.actions_component import Actions


class ActionsHostApp(App[None]):
    def __init__(self) -> None:
        super().__init__()
        self.pressed: list[str] = []

    def compose(self) -> ComposeResult:
        yield Actions()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        self.pressed.append(event.button.id)


async def test_actions_renders_parameter_labels() -> None:
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        filename_label = app.query_one("#target-filename-label", Label)
        resolution_label = app.query_one("#target-resolution-label", Label)
        assert str(filename_label.content) == "Filename:"
        assert str(resolution_label.content) == "Resolution:"


async def test_actions_filename_input_starts_empty_with_placeholder() -> None:
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        filename = app.query_one("#target-filename", Input)
        assert filename.placeholder == "Filename"
        assert filename.value == ""


async def test_actions_filename_input_accepts_typing() -> None:
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        filename = app.query_one("#target-filename", Input)
        filename.focus()
        await pilot.press(*"merged.mov")
        await pilot.pause()

        assert filename.value == "merged.mov"


async def test_actions_resolution_options_in_order_with_1080p_default() -> None:
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        radio_set = app.query_one("#target-resolution", RadioSet)
        labels = [str(rb.label) for rb in radio_set.query(RadioButton)]
        assert labels == ["1080p", "720p", "540p", "source"]
        assert radio_set.pressed_button is not None
        assert str(radio_set.pressed_button.label) == "1080p"
        assert radio_set.pressed_index == 0


async def test_actions_resolution_selection_is_exclusive() -> None:
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        radio_set = app.query_one("#target-resolution", RadioSet)
        buttons = list(radio_set.query(RadioButton))
        await pilot.click(buttons[1])
        await pilot.pause()

        assert str(radio_set.pressed_button.label) == "720p"
        assert [rb.value for rb in buttons] == [False, True, False, False]


async def test_actions_buttons_have_labels_and_primary_variant() -> None:
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        change_folder = app.query_one("#change_folder_btn", Button)
        run = app.query_one("#run_btn", Button)
        assert str(change_folder.label) == "Change Folder"
        assert str(run.label) == "Run"
        assert change_folder.variant == "primary"
        assert run.variant == "primary"


async def test_actions_buttons_post_pressed_with_their_ids() -> None:
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        await pilot.click("#change_folder_btn")
        await pilot.pause()
        await pilot.click("#run_btn")
        await pilot.pause()

        assert app.pressed == ["change_folder_btn", "run_btn"]


async def test_actions_has_merge_progress_bar_without_eta() -> None:
    # Visibility is controlled by venera.tcss, which this host app does not load;
    # the hidden-by-default check lives in tests/test_app.py.
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        bar = app.query_one("#merge-progress", ProgressBar)
        assert bar.show_eta is False
        assert not bar.has_class("running")


async def test_every_resolution_option_is_supported_by_media_transform() -> None:
    # The radio label is passed to ffmpeg as-is, so a label that is not a key in
    # HEIGHTS (or "source") would only crash when someone picked it.
    app = ActionsHostApp()

    async with app.run_test(size=(160, 30)) as pilot:
        await pilot.pause()

        radio_set = app.query_one("#target-resolution", RadioSet)
        labels = [str(rb.label) for rb in radio_set.query(RadioButton)]
        unsupported = [
            label for label in labels if label != "source" and label not in HEIGHTS
        ]
        assert unsupported == []
