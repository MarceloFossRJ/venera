import asyncio
import subprocess
from pathlib import Path

import pytest
from textual.widgets import (
    Button,
    Checkbox,
    Input,
    ProgressBar,
    RadioButton,
    RadioSet,
    SelectionList,
)
from textual.worker import WorkerCancelled

from venera.app import VeneraApp
from venera.ui_components.folder_modal_component import FolderPicker

CLIPS = ["a.mov", "b.mov", "c.mov"]


@pytest.fixture
def clip_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    # VeneraApp reads the current working directory on startup.
    for name in CLIPS:
        (tmp_path / name).write_bytes(b"\x00" * 1024)
    monkeypatch.chdir(tmp_path)
    return tmp_path


@pytest.fixture
def merge_calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple]:
    """Replace the real ffmpeg merge with an async fake that records its arguments."""
    calls: list[tuple] = []

    async def fake_mov_transform_async(
        files, output_path, resolution="source", *args, **kwargs
    ):
        calls.append((list(files), output_path, resolution))

    monkeypatch.setattr("venera.app.mov_transform_async", fake_mov_transform_async)
    return calls


def make_app() -> tuple[VeneraApp, list[dict]]:
    app = VeneraApp()
    notifications: list[dict] = []

    def record_notify(message, *, title="", severity="information", timeout=None, **_):
        notifications.append({"message": message, "title": title, "severity": severity})

    app.notify = record_notify
    return app, notifications


def file_id(app: VeneraApp, name: str) -> int:
    return next(f.id for f in app.source_files_list if f.name == name)


async def tick(pilot, app: VeneraApp, *names: str) -> None:
    selection_list = app.query_one("#source_file_component", SelectionList)
    for name in names:
        selection_list.select(file_id(app, name))
        await pilot.pause()


async def start_run(pilot, app: VeneraApp) -> None:
    """Press Run without waiting for the merge worker to finish."""
    app.query_one("#run_btn", Button).press()
    await pilot.pause()


async def press_run(pilot, app: VeneraApp) -> None:
    """Press Run and wait until the merge worker and its state handler are done."""
    await start_run(pilot, app)
    await app.workers.wait_for_complete()
    await pilot.pause()


# --- target filename prefill ---


async def test_ticking_a_file_prefills_merged_target_filename(
    clip_folder: Path,
) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "b.mov")

        assert app.query_one("#target-filename", Input).value == "b_merged.mov"


# --- run_merge: happy path ---


async def test_run_passes_selected_paths_output_and_default_resolution(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov", "b.mov")
        await press_run(pilot, app)

    assert len(merge_calls) == 1
    files, output_path, resolution = merge_calls[0]
    assert sorted(files) == [clip_folder / "a.mov", clip_folder / "b.mov"]
    assert output_path == clip_folder / "a_merged.mov"
    assert resolution == "1080p"
    assert not [n for n in notifications if n["severity"] == "error"]


@pytest.mark.parametrize("label", ["1080p", "720p", "540p", "source"])
async def test_run_passes_selected_resolution(
    clip_folder: Path, merge_calls: list[tuple], label: str
) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        radio_set = app.query_one("#target-resolution", RadioSet)
        button = next(
            rb for rb in radio_set.query(RadioButton) if str(rb.label) == label
        )
        await pilot.click(button)
        await pilot.pause()
        await press_run(pilot, app)

    assert len(merge_calls) == 1
    assert merge_calls[0][2] == label


async def test_run_uses_typed_target_filename(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        app.query_one("#target-filename", Input).value = "holiday.mov"
        await press_run(pilot, app)

    assert merge_calls[0][1] == clip_folder / "holiday.mov"


# --- run_merge: validation ---


async def test_run_with_blank_filename_warns_and_does_not_merge(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        app.query_one("#target-filename", Input).value = ""
        await press_run(pilot, app)

    assert merge_calls == []
    assert [n["severity"] for n in notifications] == ["warning"]


async def test_run_with_no_files_selected_errors_and_does_not_merge(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        app.query_one("#target-filename", Input).value = "out.mov"
        await press_run(pilot, app)

    assert merge_calls == []
    assert [n["severity"] for n in notifications] == ["error"]


async def test_run_with_no_files_selected_says_no_files(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        app.query_one("#target-filename", Input).value = "out.mov"
        await press_run(pilot, app)

    message = notifications[0]["message"].lower()
    assert "resolution" not in message
    assert "file" in message


async def test_run_refuses_to_overwrite_existing_output(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    (clip_folder / "existing.mov").write_bytes(b"keep me")
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        app.query_one("#target-filename", Input).value = "existing.mov"
        await press_run(pilot, app)

    assert merge_calls == []
    assert len(notifications) == 1


# --- merge worker: lifecycle and progress bar ---


async def test_progress_bar_hidden_before_any_merge(clip_folder: Path) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()

        bar = app.query_one("#merge-progress", ProgressBar)
        assert not bar.has_class("running")
        assert not bar.display


async def test_run_disables_button_and_shows_bar_while_merging(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = asyncio.Event()

    async def slow_merge(
        files, output_path, resolution="source", on_progress=None, **_
    ):
        await release.wait()

    monkeypatch.setattr("venera.app.mov_transform_async", slow_merge)
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await start_run(pilot, app)

        run_btn = app.query_one("#run_btn", Button)
        bar = app.query_one("#merge-progress", ProgressBar)
        assert run_btn.disabled
        assert bar.has_class("running")
        assert bar.display

        release.set()
        await app.workers.wait_for_complete()
        await pilot.pause()

        assert not run_btn.disabled
        assert not bar.has_class("running")


async def test_merge_progress_callback_updates_bar(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = asyncio.Event()

    async def reporting_merge(
        files, output_path, resolution="source", on_progress=None, **_
    ):
        on_progress(5.0, 20.0)
        await release.wait()

    monkeypatch.setattr("venera.app.mov_transform_async", reporting_merge)
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await start_run(pilot, app)

        bar = app.query_one("#merge-progress", ProgressBar)
        assert bar.total == 20.0
        assert bar.progress == 5.0

        release.set()
        await app.workers.wait_for_complete()
        await pilot.pause()


async def test_successful_merge_notifies_finished(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await press_run(pilot, app)

    assert len(merge_calls) == 1
    assert [(n["message"], n["severity"]) for n in notifications] == [
        ("Merge finished", "information")
    ]


async def test_failed_merge_notifies_error_and_resets_ui(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def failing_merge(*args, **kwargs):
        raise subprocess.CalledProcessError(1, ["ffmpeg"], stderr=b"boom")

    monkeypatch.setattr("venera.app.mov_transform_async", failing_merge)
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await press_run(pilot, app)

        # The app is still alive (exit_on_error=False) and the UI is reset.
        assert app.is_running
        assert not app.query_one("#run_btn", Button).disabled
        assert not app.query_one("#merge-progress", ProgressBar).has_class("running")

    assert [n["severity"] for n in notifications] == ["error"]
    assert notifications[0]["title"] == "Merge failed"


async def test_failed_merge_message_is_short_and_shows_ffmpeg_reason(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    long_cmd = ["ffmpeg", "-progress", "pipe:1", "-i", "/tmp/list.txt", "out.mov"]
    stderr = b"some earlier warning\nInvalid data found when processing input\n\n"

    async def failing_merge(*args, **kwargs):
        raise subprocess.CalledProcessError(1, long_cmd, stderr=stderr)

    monkeypatch.setattr("venera.app.mov_transform_async", failing_merge)
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await press_run(pilot, app)

    message = notifications[0]["message"]
    assert message == (
        "ffmpeg exited with code 1: Invalid data found when processing input"
    )
    assert "-progress" not in message  # the command line stays in the log only


@pytest.mark.parametrize(
    "error,expected",
    [
        (subprocess.CalledProcessError(2, ["ffmpeg"]), "ffmpeg exited with code 2"),
        (
            subprocess.CalledProcessError(1, ["ffmpeg"], stderr=b"x" * 300),
            "ffmpeg exited with code 1: " + "x" * 120,
        ),
        (
            FileNotFoundError(2, "No such file or directory", "ffprobe"),
            "Not found: ffprobe",
        ),
        (ValueError("No .mov files provided."), "No .mov files provided."),
    ],
)
def test_merge_error_message(error: BaseException, expected: str) -> None:
    assert VeneraApp._merge_error_message(error) == expected


# --- merge order ---


async def test_run_merges_in_tick_order(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        # Tick in reverse folder order so tick order and folder order differ.
        folder_order = [f.name for f in app.source_files_list]
        tick_order = list(reversed(folder_order))
        await tick(pilot, app, *tick_order)
        await press_run(pilot, app)

    assert merge_calls[0][0] == [clip_folder / name for name in tick_order]


# --- changing folder ---


async def test_changing_folder_updates_source_title_and_files(
    clip_folder: Path,
) -> None:
    other = clip_folder / "holiday"
    other.mkdir()
    for name in ("x.mov", "y.mov"):
        (other / name).write_bytes(b"\x00")

    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")

        await pilot.press("f")
        await pilot.pause()
        assert isinstance(app.screen, FolderPicker)
        app.screen.dismiss(other)  # as if the user picked "holiday" and pressed Select
        await pilot.pause()

        selection_list = app.query_one("#source_file_component", SelectionList)
        assert str(selection_list.border_title) == f"Source folder: {other}"
        shown = [
            selection_list.get_option_at_index(i).value
            for i in range(selection_list.option_count)
        ]
        assert sorted(shown) == sorted(f.id for f in app.source_files_list)
        assert sorted(f.name for f in app.source_files_list) == ["x.mov", "y.mov"]
        # The old selection does not carry over to the new folder.
        assert selection_list.selected == []
        assert app.selected_files_full_path_list == []


# --- keyboard bindings ---


async def test_r_key_runs_merge(clip_folder: Path, merge_calls: list[tuple]) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")  # focus stays on the source file list

        await pilot.press("r")
        await app.workers.wait_for_complete()
        await pilot.pause()

    assert len(merge_calls) == 1
    assert merge_calls[0][1] == clip_folder / "a_merged.mov"


async def test_f_key_opens_folder_picker(clip_folder: Path) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()

        await pilot.press("f")
        await pilot.pause()

        assert isinstance(app.screen, FolderPicker)


async def test_r_key_is_disabled_while_merging_and_reenabled_after(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = asyncio.Event()
    calls: list[Path] = []

    async def slow_merge(files, output_path, resolution="source", **_):
        calls.append(output_path)
        await release.wait()

    monkeypatch.setattr("venera.app.mov_transform_async", slow_merge)
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await pilot.press("r")
        await pilot.pause()
        assert len(calls) == 1
        assert app.check_action("run", ()) is None  # greyed out in the footer

        # A second press must not cancel and restart the exclusive merge worker.
        await pilot.press("r")
        await pilot.pause()
        assert len(calls) == 1
        assert app.merging
        assert app.query_one("#merge-progress", ProgressBar).has_class("running")

        release.set()
        await app.workers.wait_for_complete()
        await pilot.pause()
        assert app.check_action("run", ()) is True

        # Once finished, the key works again (the fake wrote no output file).
        await pilot.press("r")
        await pilot.pause()
        assert len(calls) == 2
        await app.workers.wait_for_complete()


async def test_typing_in_filename_input_does_not_trigger_bindings(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        filename = app.query_one("#target-filename", Input)
        filename.value = ""
        filename.focus()
        await pilot.pause()

        await pilot.press("r", "f")
        await pilot.pause()

        assert filename.value == "rf"
        assert not isinstance(app.screen, FolderPicker)

    assert merge_calls == []


# --- delete source files after a merge ---
# send_to_trash_files is always faked here: these tests never touch the real Trash.


@pytest.fixture
def trash_calls(monkeypatch: pytest.MonkeyPatch) -> list[list[Path]]:
    calls: list[list[Path]] = []

    def fake_send_to_trash_files(files: list[Path]) -> list[Path]:
        calls.append(list(files))
        return []

    monkeypatch.setattr("venera.app.send_to_trash_files", fake_send_to_trash_files)
    return calls


def tick_delete_box(app: VeneraApp, value: bool = True) -> None:
    app.query_one("#delete-source-checkbox", Checkbox).value = value


async def test_delete_box_trashes_exactly_the_merged_files_after_success(
    clip_folder: Path, merge_calls: list[tuple], trash_calls: list[list[Path]]
) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "c.mov", "a.mov")
        tick_delete_box(app)
        await press_run(pilot, app)

    assert trash_calls == [[clip_folder / "c.mov", clip_folder / "a.mov"]]
    assert trash_calls[0] == merge_calls[0][0]


async def test_unticked_delete_box_trashes_nothing(
    clip_folder: Path, merge_calls: list[tuple], trash_calls: list[list[Path]]
) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await press_run(pilot, app)

    assert len(merge_calls) == 1
    assert trash_calls == []


async def test_failed_merge_trashes_nothing_even_with_delete_box_ticked(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch, trash_calls: list[list[Path]]
) -> None:
    async def failing_merge(*args, **kwargs):
        raise subprocess.CalledProcessError(1, ["ffmpeg"], stderr=b"boom")

    monkeypatch.setattr("venera.app.mov_transform_async", failing_merge)
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        tick_delete_box(app)
        await press_run(pilot, app)

    assert trash_calls == []
    assert [n["severity"] for n in notifications] == ["error"]


async def test_cancelled_merge_trashes_nothing_even_with_delete_box_ticked(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch, trash_calls: list[list[Path]]
) -> None:
    async def endless_merge(*args, **kwargs):
        await asyncio.Event().wait()

    monkeypatch.setattr("venera.app.mov_transform_async", endless_merge)
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        tick_delete_box(app)
        await start_run(pilot, app)

        app.workers.cancel_group(app, "merge")
        with pytest.raises(WorkerCancelled):
            await app.workers.wait_for_complete()
        await pilot.pause()

        assert not app.merging
        assert not app.query_one("#run_btn", Button).disabled

    assert trash_calls == []


async def test_delete_choice_is_fixed_when_run_is_pressed(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch, trash_calls: list[list[Path]]
) -> None:
    release = asyncio.Event()

    async def slow_merge(*args, **kwargs):
        await release.wait()

    monkeypatch.setattr("venera.app.mov_transform_async", slow_merge)
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        tick_delete_box(app, True)
        await start_run(pilot, app)

        tick_delete_box(app, False)  # changing it mid-merge must not matter
        release.set()
        await app.workers.wait_for_complete()
        await pilot.pause()

    assert trash_calls == [[clip_folder / "a.mov"]]


async def test_merge_files_do_not_change_if_folder_changes_mid_merge(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch, trash_calls: list[list[Path]]
) -> None:
    release = asyncio.Event()

    async def slow_merge(*args, **kwargs):
        await release.wait()

    monkeypatch.setattr("venera.app.mov_transform_async", slow_merge)
    other = clip_folder / "other"
    other.mkdir()
    (other / "x.mov").write_bytes(b"\x00")
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        tick_delete_box(app)
        await start_run(pilot, app)

        # Simulate a folder change landing mid-merge, however it got there.
        app.source_folder = other
        app.selected_files_full_path_list = [other / "x.mov"]
        release.set()
        await app.workers.wait_for_complete()
        await pilot.pause()

    assert trash_calls == [[clip_folder / "a.mov"]]


LOCKED_DURING_MERGE = [
    "#run_btn",
    "#source_file_component",
    "#target-filename",
    "#target-resolution",
    "#delete-source-checkbox",
]


async def test_inputs_are_locked_during_merge_and_unlocked_after(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = asyncio.Event()

    async def slow_merge(*args, **kwargs):
        await release.wait()

    monkeypatch.setattr("venera.app.mov_transform_async", slow_merge)
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await start_run(pilot, app)

        for selector in LOCKED_DURING_MERGE:
            assert app.query_one(selector).disabled, f"{selector} should be locked"

        release.set()
        await app.workers.wait_for_complete()
        await pilot.pause()

        for selector in LOCKED_DURING_MERGE:
            assert not app.query_one(selector).disabled, f"{selector} should be free"


# --- delete source files: behaviour still to build (strict xfail) ---


async def run_merge_with_trash_result(
    monkeypatch: pytest.MonkeyPatch, not_trashed: list[str]
) -> list[dict]:
    def fake_send_to_trash_files(files: list[Path]) -> list[Path]:
        return [f for f in files if f.name in not_trashed]

    async def ok_merge(*args, **kwargs):
        return None

    monkeypatch.setattr("venera.app.send_to_trash_files", fake_send_to_trash_files)
    monkeypatch.setattr("venera.app.mov_transform_async", ok_merge)
    app, notifications = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov", "b.mov")
        tick_delete_box(app)
        await press_run(pilot, app)
    return notifications


async def test_success_message_says_sources_were_moved_to_trash(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    notifications = await run_merge_with_trash_result(monkeypatch, not_trashed=[])

    assert len(notifications) == 1
    assert notifications[0]["severity"] == "information"
    assert "trash" in notifications[0]["message"].lower()
    assert "2" in notifications[0]["message"]


async def test_trash_failure_is_a_warning_not_a_merge_failure(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    notifications = await run_merge_with_trash_result(
        monkeypatch, not_trashed=["b.mov"]
    )

    assert [n["severity"] for n in notifications] == ["warning"]
    assert "trash" in notifications[0]["message"].lower()
    assert all(n["title"] != "Merge failed" for n in notifications)


async def test_change_folder_is_locked_during_merge(
    clip_folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = asyncio.Event()

    async def slow_merge(*args, **kwargs):
        await release.wait()

    monkeypatch.setattr("venera.app.mov_transform_async", slow_merge)
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await start_run(pilot, app)

        try:
            assert app.query_one("#change_folder_btn", Button).disabled
            assert app.check_action("change_folder", ()) is None
            await pilot.press("f")
            await pilot.pause()
            assert not isinstance(app.screen, FolderPicker)
        finally:
            release.set()
            await app.workers.wait_for_complete()


async def test_focus_returns_to_file_list_after_merge(
    clip_folder: Path, merge_calls: list[tuple]
) -> None:
    app, _ = make_app()
    async with app.run_test(size=(160, 40)) as pilot:
        await pilot.pause()
        await tick(pilot, app, "a.mov")
        await press_run(pilot, app)

        assert app.focused is app.query_one("#source_file_component", SelectionList)
