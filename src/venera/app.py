from textual.app import App, ComposeResult
from textual.widgets import Footer, Header, Static

from venera.logging_config import setup_logging


class VeneraApp(App[None]):
    BINDINGS = [("q", "quit", "Quit")]

    def compose(self) -> ComposeResult:
        yield Header()
        yield Static("Welcome to Venera!")
        yield Footer()


def main() -> None:
    setup_logging()
    app = VeneraApp()
    app.run()
