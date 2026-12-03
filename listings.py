"""Read listing identifiers, maintain the local index, and write Excel exports."""

import csv
import json
import re
import sqlite3
from collections import Counter
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import date, datetime, time, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile

from openpyxl import Workbook, load_workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter


ID_FIELDS = ("place_id", "google_id", "cid")
PLACE_ID = re.compile(r"[A-Za-z0-9_-]{12,}")
FEATURE_ID = re.compile(r"0x[0-9a-f]{1,16}:0x[0-9a-f]{1,16}", re.IGNORECASE)
MAX_CID = 2**64 - 1
ACTIVE = ("submitting", "pending", "unavailable")
ACTIVE_SQL = ", ".join("?" for _ in ACTIVE)


def identifier_keys(kind, value):
    if value is None:
        return ()
    value = str(value).strip()
    if kind == "place_id":
        value = value.removeprefix("places/")
        if PLACE_ID.fullmatch(value) and not value.isdecimal():
            return (f"place_id:{value}",)
    elif kind == "google_id" and FEATURE_ID.fullmatch(value):
        first, second = (int(part, 16) for part in value.split(":"))
        return (f"google_id:{first:#x}:{second:#x}", f"cid:{second}")
    elif kind == "cid" and re.fullmatch(r"[0-9]{1,20}", value):
        cid = int(value)
        if 0 < cid <= MAX_CID:
            return (f"cid:{cid}",)
    return ()


def row_keys(row):
    keys = (
        key for field in ID_FIELDS
        for key in identifier_keys(field, row.get(field))
    )
    return tuple(dict.fromkeys(keys))


@dataclass(frozen=True)
class Candidate:
    keys: tuple[str, ...]
    name: str = ""
    search_queries: tuple[str, ...] = ()

    @property
    def query(self):
        return self.keys[0].split(":", 1)[1]


def pasted_candidates(text):
    candidates, invalid = [], []
    for value in re.split(r"[\s,;]+", text.strip()):
        if not value:
            continue
        prefix, separator, identifier = value.partition(":")
        if separator and prefix.lower() in ID_FIELDS:
            keys = identifier_keys(prefix.lower(), identifier)
        elif FEATURE_ID.fullmatch(value):
            keys = identifier_keys("google_id", value)
        elif value.isdecimal():
            keys = identifier_keys("cid", value)
        elif value.startswith("places/") or re.match(r"[A-Z][A-Za-z0-9_-]{11,}", value):
            keys = identifier_keys("place_id", value)
        else:
            keys = ()
        if keys:
            candidates.append(Candidate(keys))
        else:
            invalid.append(value)
    if invalid:
        raise ValueError(f"Expected listing IDs. Invalid input: {', '.join(invalid[:3])[:120]}")
    return candidates


def normalize_header(value):
    return re.sub(r"[\s-]+", "_", str(value or "").strip().lower())


def read_candidates(path):
    """Read an Outscraper-style workbook/CSV or a text list of identifiers."""
    path = Path(path)
    if path.suffix.lower() == ".txt":
        return pasted_candidates(path.read_text(encoding="utf-8-sig")), 0

    def read_table(rows):
        headers = tuple(map(normalize_header, next(rows, ())))
        if not set(headers).intersection(ID_FIELDS):
            return False
        for values in rows:
            if not any(value is not None and value != "" for value in values):
                continue
            row = dict(zip(headers, values))
            # Numeric spreadsheet cells beyond Excel's precision cannot identify a CID.
            cid = row.get("cid")
            if isinstance(cid, (int, float)) and cid >= 10**15:
                row.pop("cid")
            keys = row_keys(row)
            if keys:
                candidates.append(Candidate(keys, str(row.get("name") or "")))
            else:
                skipped[0] += 1
        return True

    candidates, skipped = [], [0]
    if path.suffix.lower() == ".xlsx":
        with closing(load_workbook(path, read_only=True, data_only=True, keep_links=False)) as book:
            has_headers = [
                read_table(sheet.iter_rows(values_only=True)) for sheet in book.worksheets
            ]
    elif path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as stream:
            has_headers = [read_table(csv.reader(stream))]
    else:
        raise ValueError("Choose an XLSX, CSV or text file.")
    if not any(has_headers):
        raise ValueError("The file needs a place_id, google_id or cid column.")
    return candidates, skipped[0]


@dataclass(frozen=True)
class Preview:
    candidate: Candidate
    status: str
    name: str = ""


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class ListingIndex:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS listings (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS identifiers (
                    key TEXT PRIMARY KEY,
                    listing_id INTEGER NOT NULL REFERENCES listings(id)
                );
                CREATE TABLE IF NOT EXISTS runs (
                    id INTEGER PRIMARY KEY,
                    created TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS requests (
                    id INTEGER PRIMARY KEY,
                    run_id INTEGER NOT NULL REFERENCES runs(id),
                    candidates TEXT NOT NULL,
                    remote_id TEXT,
                    status TEXT NOT NULL,
                    missing INTEGER NOT NULL DEFAULT 0,
                    note TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS results (
                    run_id INTEGER NOT NULL REFERENCES runs(id),
                    listing_id INTEGER NOT NULL REFERENCES listings(id),
                    record TEXT NOT NULL,
                    PRIMARY KEY (run_id, listing_id)
                );
            """)

    def connect(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        return db

    @contextmanager
    def write(self):
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    @staticmethod
    def matches(db, keys):
        placeholders = ",".join("?" for _ in keys)
        return db.execute(
            f"""SELECT DISTINCT listings.id, listings.name
                FROM identifiers JOIN listings ON listings.id = identifiers.listing_id
                WHERE key IN ({placeholders}) ORDER BY listings.id""", keys,
        ).fetchall()

    def remember(self, db, keys, name):
        matches = self.matches(db, keys)
        if len(matches) > 1:
            return False, matches[0]["id"]
        listing_id = matches[0]["id"] if matches else db.execute(
            "INSERT INTO listings(name) VALUES (?)", (name,),
        ).lastrowid
        db.executemany(
            "INSERT OR IGNORE INTO identifiers(key, listing_id) VALUES (?, ?)",
            ((key, listing_id) for key in keys),
        )
        return not matches, listing_id

    def import_collection(self, candidates):
        with self.write() as db:
            return sum(self.remember(db, item.keys, item.name)[0] for item in candidates)

    def count(self):
        with closing(self.connect()) as db:
            return db.execute("SELECT COUNT(*) FROM listings").fetchone()[0]

    @staticmethod
    def request_candidates(request):
        candidates = []
        for item in json.loads(request["candidates"]):
            if isinstance(item, dict):
                candidates.append(Candidate(
                    tuple(item["keys"]), search_queries=tuple(item.get("search_queries", ())),
                ))
            else:
                candidates.append(Candidate(tuple(item)))
        return candidates

    def classify(self, db, candidates):
        pending = {
            key
            for request in db.execute(
                f"SELECT candidates FROM requests WHERE status IN ({ACTIVE_SQL})", ACTIVE,
            )
            for candidate in self.request_candidates(request)
            for key in candidate.keys
        }
        submitted = set()
        for candidate in candidates:
            keys = set(candidate.keys)
            matches = self.matches(db, candidate.keys)
            if matches:
                yield Preview(candidate, "Already saved", matches[0]["name"] or candidate.name)
            elif keys & pending:
                yield Preview(candidate, "In progress", candidate.name)
            elif keys & submitted:
                submitted.update(keys)
                yield Preview(candidate, "Repeated input", candidate.name)
            else:
                submitted.update(keys)
                yield Preview(candidate, "New", candidate.name)

    def preview(self, candidates):
        with closing(self.connect()) as db:
            return list(self.classify(db, candidates))

    def begin_request(self, run_id, candidates):
        with self.write() as db:
            candidates = [
                item.candidate for item in self.classify(db, candidates) if item.status == "New"
            ]
            if not candidates:
                return run_id, None, []
            if run_id is None:
                run_id = db.execute(
                    "INSERT INTO runs(created) VALUES (?)", (timestamp(),),
                ).lastrowid
            request_id = db.execute(
                "INSERT INTO requests(run_id, candidates, status) VALUES (?, ?, 'submitting')",
                (run_id, json.dumps([
                    {"keys": item.keys, "search_queries": item.search_queries} for item in candidates
                ])),
            ).lastrowid
            return run_id, request_id, candidates

    def update_request(self, request_id, status, note="", remote_id=None):
        with self.write() as db:
            db.execute(
                f"""UPDATE requests SET status = ?, note = ?,
                    remote_id = COALESCE(?, remote_id)
                    WHERE id = ? AND status IN ({ACTIVE_SQL})""",
                (status, note, remote_id, request_id, *ACTIVE),
            )

    def pending_requests(self):
        with closing(self.connect()) as db:
            return db.execute(
                "SELECT * FROM requests WHERE status = 'pending' ORDER BY id",
            ).fetchall()

    def uncertain_requests(self):
        with closing(self.connect()) as db:
            return db.execute(
                "SELECT * FROM requests WHERE status IN ('submitting', 'unavailable') ORDER BY id",
            ).fetchall()

    def complete_request(self, request_id, data):
        records = (
            record for group in data
            for record in (group if isinstance(group, list) else [group])
            if isinstance(record, dict)
        )
        with self.write() as db:
            request = db.execute(
                f"SELECT * FROM requests WHERE id = ? AND status IN ({ACTIVE_SQL})",
                (request_id, *ACTIVE),
            ).fetchone()
            if request is None:
                return
            candidates = self.request_candidates(request)
            unmatched = {candidate.query: candidate for candidate in candidates}
            for record in records:
                keys = row_keys(record)
                if not keys:
                    continue
                record_query = record.get("query")
                requested = [
                    candidate for candidate in unmatched.values()
                    if candidate.query == record_query or set(candidate.keys).intersection(keys)
                ]
                if not requested:
                    continue
                keys = tuple(dict.fromkeys(
                    [*keys, *(key for candidate in requested for key in candidate.keys)]
                ))
                new, listing_id = self.remember(db, keys, str(record.get("name") or ""))
                if new:
                    search_queries = dict.fromkeys(
                        query for candidate in requested for query in candidate.search_queries
                    )
                    if search_queries:
                        record = {**record, "search_queries": "\n".join(search_queries)}
                    db.execute(
                        "INSERT INTO results VALUES (?, ?, ?)",
                        (request["run_id"], listing_id, json.dumps(record, ensure_ascii=False)),
                    )
                for candidate in requested:
                    unmatched.pop(candidate.query)
            db.execute(
                "UPDATE requests SET status = 'complete', missing = ?, note = '' WHERE id = ?",
                (len(unmatched), request_id),
            )

    def history(self):
        with closing(self.connect()) as db:
            runs = db.execute("""
                SELECT runs.id, created, COUNT(results.listing_id) AS saved
                FROM runs LEFT JOIN results ON results.run_id = runs.id
                GROUP BY runs.id ORDER BY runs.id DESC
            """).fetchall()
            requests = db.execute("SELECT * FROM requests ORDER BY id").fetchall()
        by_run = {}
        for request in requests:
            by_run.setdefault(request["run_id"], []).append(request)
        for run in runs:
            batches = by_run.get(run["id"], [])
            yield {
                "id": run["id"],
                "created": run["created"],
                "saved": run["saved"],
                "requested": sum(len(self.request_candidates(batch)) for batch in batches),
                "missing": sum(batch["missing"] for batch in batches),
                "states": Counter(batch["status"] for batch in batches),
                "notes": [batch["note"] for batch in batches if batch["note"]],
                "remaining": sum(
                    len(self.request_candidates(batch)) for batch in batches if batch["status"] in ACTIVE
                ),
            }

    def records(self, run_id):
        with closing(self.connect()) as db:
            cursor = db.execute(
                "SELECT record FROM results WHERE run_id = ? ORDER BY listing_id", (run_id,),
            )
            return [json.loads(row[0]) for row in cursor]


EXPORT_FIELDS = (
    "name", "place_id", "google_id", "cid", "address", "full_address", "city", "country",
    "search_queries", "phone", "website", "site", "category", "type", "rating", "reviews", "business_status",
)


def excel_cell(sheet, value):
    if isinstance(value, (dict, list)):
        value = json.dumps(value, ensure_ascii=False)
    if isinstance(value, str):
        value = ILLEGAL_CHARACTERS_RE.sub("", value)[:32767]
    cell = WriteOnlyCell(sheet, value=value)
    if isinstance(value, str):
        cell.data_type = "s"
    return cell


def export_workbook(path, records):
    if not records:
        raise ValueError("This run has no newly saved listings.")
    path = Path(path)
    fields = dict.fromkeys((*EXPORT_FIELDS, *(key for row in records for key in row)))
    if not any("search_queries" in row for row in records):
        fields.pop("search_queries")
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("New listings")
    sheet.freeze_panes = "B2"
    sheet.auto_filter.ref = f"A1:{get_column_letter(len(fields))}{len(records) + 1}"
    for index, field in enumerate(fields, 1):
        sheet.column_dimensions[get_column_letter(index)].width = (
            38 if field in {"name", "place_id", "google_id", "address", "full_address", "website", "search_queries"}
            else max(14, min(27, len(field) + 4))
        )
    headers = [excel_cell(sheet, field) for field in fields]
    for cell in headers:
        cell.fill = PatternFill("solid", fgColor="2449AD")
        cell.font = Font(color="FFFFFF", bold=True)
        cell.alignment = Alignment(vertical="center")
    sheet.append(headers)
    for row_number, row in enumerate(records, start=2):
        values = []
        queries = row.get("search_queries", "")
        if isinstance(queries, str) and queries:
            sheet.row_dimensions[row_number].height = min(90, 16 * (queries.count("\n") + 1))
        for field in fields:
            value = row.get(field)
            if value is not None and (
                field in ID_FIELDS or field in {"phone", "postal_code"}
                or isinstance(value, (date, time))
            ):
                value = str(value)
            cell = excel_cell(sheet, value)
            if field == "search_queries" and value:
                cell.alignment = Alignment(vertical="top", wrap_text=True)
            values.append(cell)
        sheet.append(values)
    with NamedTemporaryFile(suffix=".xlsx", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
    try:
        workbook.save(temporary)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
