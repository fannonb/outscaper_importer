"""Desktop interface for exporting Google Maps listings through Outscraper."""

import argparse
from collections import Counter
from datetime import datetime
import os
from pathlib import Path
from queue import Empty, SimpleQueue
from threading import Thread
import tkinter as tk
from tkinter import filedialog, messagebox, simpledialog, ttk
import webbrowser

from listings import Candidate, ListingIndex, export_workbook, identifier_keys
from listings import pasted_candidates, read_candidates
from providers import collect_pending, discover_batch, start_run
from search_dialog import SearchDialog, SearchSelection


DATABASE = Path(__file__).resolve().parent / "data" / "listings.sqlite3"
OUTSCRAPER_KEY_PAGE = "https://scraper.center/api-key"
GOOGLE_KEY_HELP = "https://developers.google.com/maps/documentation/places/web-service/get-api-key"
BACKGROUND = "#F4F6FA"
SURFACE = "#FFFFFF"
INK = "#172341"
MUTED = "#52627F"
ACCENT = "#2449AD"
SUCCESS = "#156550"
DANGER = "#9A3529"
FILE_TYPES = [("Listing files", "*.xlsx *.csv *.txt"), ("All files", "*.*")]
PREVIEW_STATES = ("New", "Already saved", "Repeated input", "In progress")


class ExportApp:
    def __init__(self, root, index):
        self.root = root
        self.index = index
        self.keys = {
            "Outscraper": os.environ.get("OUTSCRAPER_API_KEY", ""),
            "Google Places": os.environ.get("GOOGLE_MAPS_API_KEY", ""),
        }
        self.candidates = []
        self.preview_rows = []
        self.search_selection = SearchSelection()
        self.runs = {}
        self.busy = False
        self.poll_at = None
        self.completed = SimpleQueue()
        self.progress_updates = SimpleQueue()
        self.status = tk.StringVar(value="Ready to compare listings.")
        self.library_count = tk.StringVar()
        self.input_source = tk.StringVar(value="Load a candidate file, paste IDs, or search Google Places.")
        self.history_note = tk.StringVar(value="Select an export run to see its details.")
        self.summary = {label: tk.StringVar(value="0") for label in PREVIEW_STATES}
        root.title("Listing Export")
        root.geometry("1130x770")
        root.minsize(970, 700)
        root.configure(bg=BACKGROUND)
        self.style()
        self.build()
        self.refresh()
        self.root.after(120, self.drain)
        self.schedule_poll()

    def style(self):
        style = ttk.Style(self.root)
        style.theme_use("clam")
        style.configure(".", font=("Segoe UI", 10))
        style.configure("TFrame", background=BACKGROUND)
        style.configure("Card.TFrame", background=SURFACE)
        style.configure("TLabel", background=BACKGROUND, foreground=INK)
        style.configure("Card.TLabel", background=SURFACE, foreground=INK)
        style.configure("Hint.TLabel", background=BACKGROUND, foreground=MUTED)
        style.configure("CardHint.TLabel", background=SURFACE, foreground=MUTED)
        style.configure("Card.TCheckbutton", background=SURFACE, foreground=INK)
        style.map("Card.TCheckbutton", background=[("active", "#EEF2F9")])
        style.configure("Title.TLabel", background=SURFACE, foreground=INK, font=("Segoe UI Semibold", 25))
        style.configure("Section.TLabel", background=SURFACE, foreground=INK, font=("Segoe UI Semibold", 13))
        style.configure("Number.TLabel", background=SURFACE, foreground=INK, font=("Segoe UI Semibold", 22))
        style.configure("TButton", padding=(12, 7), background=SURFACE, foreground=INK, bordercolor="#CDD5E4")
        style.map("TButton", background=[("active", "#E9EEF9")], foreground=[("disabled", "#65728C")])
        style.configure("Primary.TButton", background=ACCENT, foreground=SURFACE, bordercolor=ACCENT)
        style.map("Primary.TButton", background=[("disabled", "#E0E6F3"), ("active", "#193988")],
                  foreground=[("disabled", "#536381")])
        style.configure("TEntry", padding=(8, 7), fieldbackground=SURFACE, bordercolor="#CDD5E4")
        style.configure("TNotebook", background=BACKGROUND, borderwidth=0)
        style.configure("TNotebook.Tab", padding=(19, 9), background=BACKGROUND, foreground=MUTED)
        style.map("TNotebook.Tab", background=[("selected", SURFACE)], foreground=[("selected", ACCENT)])
        style.configure("Treeview", background=SURFACE, fieldbackground=SURFACE, foreground=INK,
                        rowheight=30, bordercolor="#DFE5EF")
        style.configure("Treeview.Heading", background="#EDF1F8", foreground=INK, padding=(8, 7),
                        font=("Segoe UI Semibold", 9))
        style.map("Treeview", background=[("selected", "#DDE7FF")], foreground=[("selected", INK)])
        style.configure("Footer.TLabel", background=SURFACE, foreground=MUTED)
        style.configure("Error.TLabel", background=SURFACE, foreground=DANGER)

    def build(self):
        header = ttk.Frame(self.root, style="Card.TFrame", padding=(26, 16, 26, 16))
        header.pack(fill="x")
        heading = ttk.Frame(header, style="Card.TFrame")
        heading.pack(side="left")
        ttk.Label(heading, text="Listing Export", style="Title.TLabel").pack(anchor="w")
        ttk.Label(heading, text="Compare Google Maps listings before fetching details from Outscraper.",
                  style="CardHint.TLabel").pack(anchor="w", pady=(2, 0))
        self.key_button = ttk.Button(header, text="API keys", command=self.key_dialog)
        self.key_button.pack(side="right")

        footer = ttk.Frame(self.root, style="Card.TFrame", padding=(26, 8))
        footer.pack(side="bottom", fill="x")
        self.busy_bar = ttk.Progressbar(footer, mode="indeterminate", length=100)
        self.status_label = ttk.Label(footer, textvariable=self.status, style="Footer.TLabel", wraplength=830)
        self.status_label.pack(side="left")
        self.tabs = ttk.Notebook(self.root)
        self.tabs.pack(fill="both", expand=True, padx=25, pady=(12, 14))
        self.workspace = ttk.Frame(self.tabs, padding=(0, 13, 0, 0))
        self.history_tab = ttk.Frame(self.tabs, padding=(0, 13, 0, 0))
        self.tabs.add(self.workspace, text="New export")
        self.tabs.add(self.history_tab, text="Export history")
        self.build_workspace()
        self.build_history()

    def build_workspace(self):
        sidebar = ttk.Frame(self.workspace, width=315)
        sidebar.pack(side="left", fill="y", padx=(0, 14))
        sidebar.pack_propagate(False)
        library = ttk.Frame(sidebar, style="Card.TFrame", padding=15)
        library.pack(fill="x", pady=(0, 13))
        ttk.Label(library, text="Saved listings", style="Section.TLabel").pack(anchor="w")
        ttk.Label(library, style="Number.TLabel", textvariable=self.library_count).pack(anchor="w")
        ttk.Label(library, text="Import previous exports to skip their listings.",
                  style="CardHint.TLabel", wraplength=272).pack(anchor="w", pady=(2, 9))
        self.import_button = ttk.Button(library, text="Import previous export…", command=self.import_file)
        self.import_button.pack(fill="x")

        candidates = ttk.Frame(sidebar, style="Card.TFrame", padding=15)
        candidates.pack(fill="x")
        ttk.Label(candidates, text="Find candidates", style="Section.TLabel").pack(anchor="w")
        self.filters_button = ttk.Button(
            candidates, text="Choose categories and locations…", command=self.choose_search,
            style="Primary.TButton",
        )
        self.filters_button.pack(fill="x", pady=(9, 6))
        self.file_button = ttk.Button(candidates, text="Open candidate file…", command=self.load_file)
        self.file_button.pack(fill="x", pady=(0, 6))
        self.paste_button = ttk.Button(candidates, text="Paste listing IDs…", command=self.paste_ids)
        self.paste_button.pack(fill="x")
        ttk.Separator(candidates).pack(fill="x", pady=13)
        ttk.Label(candidates, text="Or enter a Google Places search", style="Card.TLabel").pack(anchor="w")
        self.search = ttk.Entry(candidates)
        self.search.pack(fill="x", pady=(5, 6))
        self.search.bind("<Return>", lambda event: self.search_places())
        ttk.Label(candidates, text="For example, dentists in Nairobi, Kenya.",
                  style="CardHint.TLabel", wraplength=270).pack(anchor="w")
        self.search_button = ttk.Button(candidates, text="Find listing IDs", command=self.search_places)
        self.search_button.pack(fill="x", pady=(8, 0))

        right = ttk.Frame(self.workspace)
        right.pack(side="left", fill="both", expand=True)
        counts = ttk.Frame(right)
        counts.pack(fill="x", pady=(0, 13))
        for column, label in enumerate(PREVIEW_STATES):
            counts.columnconfigure(column, weight=1, uniform="summary")
            tile = ttk.Frame(counts, style="Card.TFrame", padding=(11, 9))
            tile.grid(row=0, column=column, sticky="ew", padx=(0, 8 if column < 3 else 0))
            ttk.Label(tile, textvariable=self.summary[label], style="Number.TLabel").pack(anchor="w")
            ttk.Label(tile, text=label, style="CardHint.TLabel").pack(anchor="w")

        preview = ttk.Frame(right, style="Card.TFrame", padding=14)
        preview.pack(fill="both", expand=True)
        ttk.Label(preview, text="Export preview", style="Section.TLabel").pack(anchor="w")
        ttk.Label(preview, textvariable=self.input_source, style="CardHint.TLabel", wraplength=515).pack(
            anchor="w", pady=(3, 9),
        )
        table = ttk.Frame(preview, style="Card.TFrame")
        self.preview_table = self.table(
            table, (("status", "Status", 113), ("name", "Listing", 145), ("id", "Listing ID", 234)),
        )
        self.preview_table.tag_configure("New", foreground=SUCCESS)
        self.preview_table.tag_configure("Already saved", foreground=MUTED)

        actions = ttk.Frame(preview, style="Card.TFrame")
        actions.pack(side="bottom", fill="x", pady=(13, 0))
        self.export_button = ttk.Button(
            actions, text="Fetch new listings", style="Primary.TButton", command=self.export_new,
        )
        self.export_button.pack(side="right")
        ttk.Label(actions, text="Only IDs marked New are sent to Outscraper.", wraplength=260,
                  style="CardHint.TLabel").pack(side="left")
        table.pack(fill="both", expand=True)

    @staticmethod
    def table(parent, columns):
        table = ttk.Treeview(parent, columns=[key for key, _, _ in columns], show="headings",
                             selectmode="browse")
        for key, label, width in columns:
            table.heading(key, text=label)
            table.column(key, width=width, minwidth=70, stretch=True)
        bar = ttk.Scrollbar(parent, orient="vertical", command=table.yview)
        table.configure(yscrollcommand=bar.set)
        bar.pack(side="right", fill="y")
        horizontal = ttk.Scrollbar(parent, orient="horizontal", command=table.xview)
        table.configure(xscrollcommand=horizontal.set)
        horizontal.pack(side="bottom", fill="x")
        table.pack(fill="both", expand=True)
        return table

    def build_history(self):
        card = ttk.Frame(self.history_tab, style="Card.TFrame", padding=17)
        card.pack(fill="both", expand=True)
        ttk.Label(card, text="Export history", style="Section.TLabel").pack(anchor="w")
        ttk.Label(card, text="Completed listings can be saved to Excel again from this history.",
                  style="CardHint.TLabel").pack(anchor="w", pady=(3, 12))
        frame = ttk.Frame(card, style="Card.TFrame")
        self.history_table = self.table(frame, (
            ("run", "Run", 65), ("time", "Started", 170), ("sent", "Candidate IDs", 115),
            ("saved", "Newly saved", 115), ("state", "Status", 159),
        ))
        self.history_table.bind("<<TreeviewSelect>>", lambda event: self.history_selection())
        buttons = ttk.Frame(card, style="Card.TFrame")
        buttons.pack(side="bottom", fill="x")
        self.poll_button = ttk.Button(buttons, text="Check pending requests", command=self.poll)
        self.poll_button.pack(side="left")
        self.resolve_button = ttk.Button(buttons, text="Resolve blocked request…", command=self.resolve_request)
        self.resolve_button.pack(side="left", padx=(8, 0))
        self.save_button = ttk.Button(
            buttons, text="Save Excel…", style="Primary.TButton", command=self.save_run,
        )
        self.save_button.pack(side="right")
        ttk.Label(card, textvariable=self.history_note, wraplength=770, style="CardHint.TLabel").pack(
            side="bottom", fill="x", pady=(10, 6),
        )
        frame.pack(fill="both", expand=True)

    def set_status(self, message, error=False):
        self.status.set(message)
        self.status_label.configure(style="Error.TLabel" if error else "Footer.TLabel")

    def refresh(self):
        self.library_count.set(f"{self.index.count():,}")
        self.preview_rows = self.index.preview(self.candidates)
        counts = Counter(row.status for row in self.preview_rows)
        for state in PREVIEW_STATES:
            self.summary[state].set(f"{counts[state]:,}")
        self.preview_table.delete(*self.preview_table.get_children())
        for row in self.preview_rows:
            self.preview_table.insert("", "end", values=(
                row.status, row.name or "—", row.candidate.query,
            ), tags=(row.status,))
        selected = self.selected_run()
        self.runs = {run["id"]: run for run in self.index.history()}
        self.history_table.delete(*self.history_table.get_children())
        for run in self.runs.values():
            started = datetime.fromisoformat(run["created"]).astimezone().strftime("%b %d, %Y %H:%M")
            states = run["states"]
            if states["submitting"] or states["unavailable"]:
                status = "Needs review"
            elif states["pending"]:
                status = "Waiting for results"
            elif states["failed"]:
                status = "Finished with errors"
            elif run["missing"]:
                status = "Some IDs unresolved"
            else:
                status = "Complete"
            self.history_table.insert("", "end", iid=str(run["id"]), values=(
                run["id"], started, run["requested"], run["saved"], status,
            ))
        if self.runs:
            self.history_table.selection_set(str(selected or next(iter(self.runs))))
        self.history_selection()
        self.set_buttons()

    def selected_run(self):
        selection = self.history_table.selection()
        return int(selection[0]) if selection else None

    def history_selection(self):
        run = self.runs.get(self.selected_run())
        if run is None:
            self.history_note.set("No export runs yet.")
        else:
            detail = f"{run['saved']:,} new listings saved · {run['remaining']:,} awaiting results or review"
            if run["missing"]:
                detail += f" · {run['missing']:,} IDs returned no matching listing"
            if run["notes"]:
                detail += f". {run['notes'][0]}"
            self.history_note.set(detail)
        self.save_button.configure(state="normal" if run and run["saved"] and not self.busy else "disabled")

    def set_buttons(self):
        available = "disabled" if self.busy else "normal"
        for widget in (self.import_button, self.file_button, self.paste_button,
                       self.filters_button, self.search_button, self.search, self.key_button):
            widget.configure(state=available)
        exportable = any(row.status == "New" for row in self.preview_rows)
        self.export_button.configure(state=available if exportable else "disabled")
        self.poll_button.configure(state=available if self.index.pending_requests() else "disabled")
        self.resolve_button.configure(state=available if self.index.uncertain_requests() else "disabled")
        self.history_selection()

    def run_worker(self, label, work, finish):
        if self.busy:
            return
        self.busy = True
        self.set_status(label)
        self.busy_bar.pack(side="right", padx=(8, 0))
        self.busy_bar.start()
        self.set_buttons()

        def execute():
            try:
                self.completed.put((finish, work(), None))
            except Exception as error:
                self.completed.put((finish, None, error))

        Thread(target=execute, daemon=True).start()

    def drain(self):
        try:
            finish, result, error = self.completed.get_nowait()
        except Empty:
            while not self.progress_updates.empty():
                self.set_status(self.progress_updates.get_nowait())
            self.root.after(120, self.drain)
            return
        while not self.progress_updates.empty():
            self.progress_updates.get_nowait()
        self.busy = False
        self.busy_bar.stop()
        self.busy_bar.pack_forget()
        if error:
            self.set_status(str(error), error=True)
        else:
            finish(result)
        self.refresh()
        self.root.after(120, self.drain)

    def import_file(self):
        path = filedialog.askopenfilename(parent=self.root, title="Import previous export", filetypes=FILE_TYPES)
        if not path:
            return

        def read_and_import():
            candidates, skipped = read_candidates(path)
            return len(candidates), skipped, self.index.import_collection(candidates)

        def imported(result):
            checked, invalid, added = result
            self.set_status(f"Imported {added:,} new IDs into the saved index. "
                            f"{checked - added:,} already represented, {invalid:,} lacked a usable ID.")

        self.run_worker("Reading the previous export…", read_and_import, imported)

    def load_file(self):
        path = filedialog.askopenfilename(parent=self.root, title="Open candidate file", filetypes=FILE_TYPES)
        if path:
            self.run_worker("Reading candidate listings…", lambda: read_candidates(path),
                            lambda result: self.set_candidates(*result, source=Path(path).name))

    def set_candidates(self, candidates, skipped, source):
        self.candidates = candidates
        self.input_source.set(source)
        self.set_status(f"Compared {len(candidates):,} candidate rows. {skipped:,} rows lacked a usable ID.")

    def paste_ids(self):
        modal = tk.Toplevel(self.root, background=SURFACE)
        modal.title("Paste listing IDs")
        modal.transient(self.root)
        modal.grab_set()
        pane = ttk.Frame(modal, style="Card.TFrame", padding=16)
        pane.pack(fill="both", expand=True)
        ttk.Label(pane, text="Paste Google place IDs, feature IDs, or CIDs.", style="Card.TLabel").pack(anchor="w")
        entry = tk.Text(pane, width=62, height=10, font=("Consolas", 10), padx=8, pady=8,
                        relief="solid", borderwidth=1)
        entry.pack(fill="both", expand=True, pady=(9, 10))

        def compare():
            try:
                candidates = pasted_candidates(entry.get("1.0", "end"))
                if not candidates:
                    raise ValueError("Paste at least one listing ID.")
            except ValueError as error:
                messagebox.showerror("Check listing IDs", str(error), parent=modal)
                return
            modal.destroy()
            self.set_candidates(candidates, 0, "Pasted listing IDs")
            self.refresh()

        ttk.Button(pane, text="Compare IDs", style="Primary.TButton", command=compare).pack(side="right")
        modal.bind("<Escape>", lambda event: modal.destroy())
        entry.focus_set()

    def key_dialog(self, label=None):
        modal = tk.Toplevel(self.root, background=SURFACE)
        modal.title("API keys")
        modal.transient(self.root)
        modal.resizable(False, False)
        modal.grab_set()
        panel = ttk.Frame(modal, style="Card.TFrame", padding=18)
        panel.pack(fill="both", expand=True)
        ttk.Label(panel, text="API keys", style="Section.TLabel").grid(row=0, column=0, sticky="w")
        ttk.Label(panel, text="Keys entered here are kept for this session.", style="CardHint.TLabel").grid(
            row=1, column=0, columnspan=2, sticky="w", pady=(2, 12),
        )
        fields = {}
        for row, (provider, url) in enumerate((
            ("Outscraper", OUTSCRAPER_KEY_PAGE), ("Google Places", GOOGLE_KEY_HELP),
        ), start=2):
            ttk.Label(panel, text=provider, style="Card.TLabel").grid(row=row * 2, column=0, sticky="w")
            field = ttk.Entry(panel, width=40, show="•")
            field.insert(0, self.keys[provider])
            field.grid(row=row * 2 + 1, column=0, sticky="ew", pady=(3, 13))
            ttk.Button(panel, text="Get key", command=lambda url=url: webbrowser.open(url)).grid(
                row=row * 2 + 1, column=1, padx=(8, 0), pady=(3, 13),
            )
            fields[provider] = field

        def save():
            self.keys.update({provider: field.get().strip() for provider, field in fields.items()})
            modal.destroy()
            self.set_status("API settings updated for this session.")
            self.schedule_poll(reset=True)

        ttk.Button(panel, text="Use keys", style="Primary.TButton", command=save).grid(
            row=9, column=1, sticky="e",
        )
        modal.bind("<Return>", lambda event: save())
        modal.bind("<Escape>", lambda event: modal.destroy())
        fields[label or "Outscraper"].focus_set()
        self.root.wait_window(modal)

    def require_key(self, provider):
        if not self.keys[provider]:
            self.key_dialog(provider)
        return self.keys[provider]

    def search_places(self):
        if self.busy:
            return
        query = self.search.get().strip()
        if not query:
            self.set_status("Enter a category and location to search.", error=True)
            self.search.focus_set()
            return
        self.discover([query], f"Google Places · {query}")

    def choose_search(self):
        dialog = SearchDialog(self.root, self.search_selection)
        if dialog.result is not None:
            self.search_selection = dialog.result
            self.discover(
                dialog.result.queries,
                f"Google Places · {len(dialog.result.categories):,} categories · "
                f"{len(dialog.result.locations):,} locations",
            )

    def discover(self, queries, source):
        key = self.require_key("Google Places")
        if not key:
            return

        def found(discovery):
            candidates = [
                Candidate(keys, search_queries=tuple(matched_queries))
                for value, matched_queries in discovery.matches.items()
                if (keys := identifier_keys("place_id", value))
            ]
            self.set_candidates(candidates, 0, source)
            status = f"{discovery.completed:,}/{len(queries):,} searches finished. " \
                     f"Found {len(candidates):,} unique candidate IDs."
            if discovery.capped:
                status += f" {discovery.capped:,} reached Google's 60-result limit."
            if discovery.error:
                status += f" Preview shows completed searches. {discovery.error}"
            self.set_status(status, error=bool(discovery.error))

        self.run_worker(
            "Searching Google Places for listing IDs…",
            lambda: discover_batch(key, queries, self.progress_updates.put), found,
        )

    def export_new(self):
        ready = [row.candidate for row in self.index.preview(self.candidates) if row.status == "New"]
        if not ready:
            self.set_status("Every candidate is already saved or in progress.")
            self.refresh()
            return
        key = self.require_key("Outscraper")
        if not key or not messagebox.askokcancel(
            "Fetch new listings",
            f"Send up to {len(ready):,} unseen IDs to Outscraper? Normal Outscraper usage charges can apply.",
            parent=self.root, default="cancel",
        ):
            return

        def started(result):
            run_id, sent, error = result
            self.set_status(error or f"Submitted {sent:,} IDs. Results will appear in Export history.", bool(error))
            if run_id:
                self.tabs.select(self.history_tab)
            self.schedule_poll(reset=True)

        self.run_worker("Submitting new listing IDs to Outscraper…",
                        lambda: start_run(self.index, key, ready), started)

    def schedule_poll(self, reset=False):
        if reset and self.poll_at is not None:
            self.root.after_cancel(self.poll_at)
            self.poll_at = None
        if self.poll_at is None and self.keys["Outscraper"] and self.index.pending_requests():
            self.poll_at = self.root.after(6000, self.auto_poll)

    def auto_poll(self):
        self.poll_at = None
        if self.busy:
            self.schedule_poll()
        else:
            self.poll(automatic=True)

    def poll(self, automatic=False):
        if not self.index.pending_requests():
            return
        key = self.keys["Outscraper"] if automatic else self.require_key("Outscraper")
        if not key:
            return

        def collected(error):
            if error:
                self.set_status(error, error=True)
                return
            waiting = len(self.index.pending_requests())
            self.set_status(f"{waiting:,} request batches are still processing." if waiting
                            else "Requests checked. Select a run with saved listings to download Excel.")
            self.schedule_poll()

        self.run_worker("Checking Outscraper for results…", lambda: collect_pending(self.index, key), collected)

    def resolve_request(self):
        requests = self.index.uncertain_requests()
        if not requests:
            return
        request = requests[0]
        choice = simpledialog.askstring(
            "Resolve blocked request",
            f"Run {request['run_id']}, batch {request['id']}: "
            f"{len(self.index.request_candidates(request)):,} IDs are held to avoid sending them twice.\n\n"
            "Enter the request ID from Outscraper to check its results. "
            "Enter RETRY only after checking the request in Outscraper.",
            initialvalue=request["remote_id"] or "", parent=self.root,
        )
        if not choice or not choice.strip():
            return
        if choice.strip() == "RETRY":
            self.index.update_request(request["id"], "failed", "Released for manual retry.")
            self.set_status("Batch released. Preview the candidates before starting another export.")
        else:
            self.index.update_request(request["id"], "pending", remote_id=choice.strip())
            self.set_status("Request ID attached. Use Check pending requests to retrieve its results.")
            self.schedule_poll(reset=True)
        self.refresh()

    def save_run(self):
        run_id = self.selected_run()
        if run_id is None:
            return
        path = filedialog.asksaveasfilename(
            parent=self.root, title="Save newly fetched listings",
            initialfile=f"listings-run-{run_id}.xlsx", defaultextension=".xlsx",
            filetypes=[("Excel workbook", "*.xlsx")],
        )
        if path:
            self.run_worker("Writing Excel workbook…",
                            lambda: export_workbook(path, self.index.records(run_id)),
                            lambda _: self.set_status(f"Saved {Path(path).name}."))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--import-existing", type=Path, help="Import prior listing IDs and exit.")
    args = parser.parse_args()
    index = ListingIndex(DATABASE)
    if args.import_existing:
        rows, skipped = read_candidates(args.import_existing)
        added = index.import_collection(rows)
        print(f"{added} newly indexed, {len(rows) - added} already represented, "
              f"{skipped} without an ID, {index.count()} saved in total.")
        return
    root = tk.Tk()
    ExportApp(root, index)
    root.mainloop()


if __name__ == "__main__":
    main()
