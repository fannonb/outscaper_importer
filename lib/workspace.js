import { mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { candidateQuery, rowCandidate } from "./identifiers.js";
import { listingDetails } from "./listing-details.js";
import { matchesMedicalCategory, requestedMedicalCategories } from "./medical-categories.js";

const active = "'submitting','pending','unavailable'";

function requestCandidates(request) {
  return JSON.parse(request.candidates).map((item) => Array.isArray(item)
    ? { keys: item, searches: [] }
    : { keys: item.keys, searches: item.search_queries ?? [] });
}

export class Workspace {
  constructor(path = process.env.LISTING_DATABASE_PATH || resolve("data/listings.sqlite3")) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { timeout: 15000 });
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS listings (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS identifiers (key TEXT PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id));
      CREATE TABLE IF NOT EXISTS listing_details (
        listing_id INTEGER PRIMARY KEY REFERENCES listings(id),
        details TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS listing_records (
        listing_id INTEGER PRIMARY KEY REFERENCES listings(id),
        record TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, created TEXT NOT NULL);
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
      CREATE TABLE IF NOT EXISTS search_requests (
        request_id INTEGER PRIMARY KEY REFERENCES requests(id),
        queries TEXT NOT NULL,
        limit_per_query INTEGER NOT NULL,
        returned INTEGER NOT NULL DEFAULT 0,
        duplicates INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS imported_files (
        id INTEGER PRIMARY KEY,
        created TEXT NOT NULL,
        name TEXT NOT NULL,
        digest TEXT NOT NULL,
        contents BLOB NOT NULL,
        added INTEGER NOT NULL,
        existing INTEGER NOT NULL,
        skipped INTEGER NOT NULL,
        UNIQUE (name, digest)
      );
      CREATE INDEX IF NOT EXISTS identifiers_listing ON identifiers(listing_id);
      CREATE INDEX IF NOT EXISTS requests_run ON requests(run_id);
    `);
    this.restoreDetailsFromResults();
  }

  transaction(work) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  match(keys) {
    const slots = keys.map(() => "?").join(", ");
    return this.db.prepare(`SELECT DISTINCT l.id, l.name FROM identifiers AS i
      JOIN listings AS l ON i.listing_id = l.id WHERE i.key IN (${slots}) ORDER BY l.id`).all(...keys);
  }

  remember(candidate) {
    const matches = this.match(candidate.keys);
    if (matches.length > 1) return { id: matches[0].id, added: false };
    const id = matches[0]?.id ?? this.db.prepare("INSERT INTO listings(name) VALUES (?)").run(candidate.name).lastInsertRowid;
    if (matches.length && !matches[0].name && candidate.name) {
      this.db.prepare("UPDATE listings SET name=? WHERE id=?").run(candidate.name, id);
    }
    const addKey = this.db.prepare("INSERT OR IGNORE INTO identifiers(key, listing_id) VALUES (?, ?)");
    for (const key of candidate.keys) addKey.run(key, id);
    const updated = candidate.details ? this.storeDetails(id, candidate.details) : false;
    if (candidate.record) this.storeRecord(id, candidate.record);
    return { id, added: matches.length === 0, updated };
  }

  storeDetails(id, details) {
    const saved = this.db.prepare("SELECT details FROM listing_details WHERE listing_id=?").get(id);
    const current = saved ? JSON.parse(saved.details) : {};
    const merged = { ...details, ...current };
    const updated = Object.keys(merged).length > Object.keys(current).length;
    if (updated || !saved) {
      this.db.prepare(`INSERT INTO listing_details(listing_id, details) VALUES (?, ?)
        ON CONFLICT(listing_id) DO UPDATE SET details=excluded.details`).run(id, JSON.stringify(merged));
    }
    return updated;
  }

  storeRecord(id, record) {
    const saved = this.db.prepare("SELECT record FROM listing_records WHERE listing_id=?").get(id);
    const current = saved ? JSON.parse(saved.record) : {};
    const values = Object.entries(record).filter(([key, value]) => {
      const previous = Object.hasOwn(current, key) ? current[key] : null;
      return (previous == null || previous === "") && value != null && value !== "";
    });
    if (values.length || !saved) this.db.prepare(`INSERT INTO listing_records(listing_id, record) VALUES (?, ?)
      ON CONFLICT(listing_id) DO UPDATE SET record=excluded.record`)
      .run(id, JSON.stringify({ ...current, ...Object.fromEntries(values) }));
  }

  restoreDetailsFromResults() {
    const records = this.db.prepare(`SELECT r.listing_id, r.record FROM results AS r
      LEFT JOIN listing_details AS d ON r.listing_id=d.listing_id
      LEFT JOIN listing_records AS source ON source.listing_id=r.listing_id
      WHERE (d.listing_id IS NULL OR source.listing_id IS NULL) AND json_valid(r.record)
      ORDER BY r.run_id`).all();
    if (records.length) this.transaction(() => {
      for (const row of records) {
        const record = JSON.parse(row.record) || {};
        this.storeDetails(row.listing_id, listingDetails(record));
        this.storeRecord(row.listing_id, record);
      }
    });
  }

  import(candidates, file) {
    const digest = file && createHash("sha256").update(file.contents).digest("hex");
    return this.transaction(() => {
      let added = 0;
      const enriched = new Set();
      for (const candidate of candidates) {
        const result = this.remember(candidate);
        added += Number(result.added);
        if (!result.added && result.updated) enriched.add(result.id);
      }
      const existing = candidates.length - added;
      if (file) {
        this.db.prepare(`INSERT INTO imported_files(created, name, digest, contents, added, existing, skipped)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(name, digest) DO NOTHING`)
          .run(new Date().toISOString(), file.name, digest, file.contents, added, existing, file.skipped);
      }
      return { added, existing, detailsUpdated: enriched.size };
    });
  }

  importedFiles() {
    return this.db.prepare(`SELECT id, created, name, added, existing, skipped
      FROM imported_files ORDER BY id DESC`).all().map((file) => ({ ...file }));
  }

  importedFile(id) {
    return this.db.prepare("SELECT name, contents FROM imported_files WHERE id=?").get(id);
  }

  preview(candidates) {
    const activeKeys = new Set(this.db.prepare(`SELECT candidates FROM requests WHERE status IN (${active})`).all()
      .flatMap((request) => requestCandidates(request).flatMap((item) => item.keys)));
    const visited = new Set();
    const counts = { new: 0, saved: 0, repeat: 0, progress: 0 };
    const rows = candidates.map((candidate) => {
      const [match] = this.match(candidate.keys);
      const status = match ? "saved"
        : candidate.keys.some((key) => activeKeys.has(key)) ? "progress"
        : candidate.keys.some((key) => visited.has(key)) ? "repeat" : "new";
      if (status === "new" || status === "repeat") candidate.keys.forEach((key) => visited.add(key));
      counts[status] += 1;
      return { candidate, query: candidateQuery(candidate), status, name: match?.name || candidate.name };
    });
    return { rows, counts };
  }

  reserve(runId, candidates) {
    return this.transaction(() => {
      const ready = this.preview(candidates).rows.filter(({ status }) => status === "new").map(({ candidate }) => candidate);
      if (!ready.length) return { runId, ready };
      if (runId == null) {
        runId = Number(this.db.prepare("INSERT INTO runs(created) VALUES (?)").run(new Date().toISOString()).lastInsertRowid);
      }
      const serialized = ready.map(({ keys, searches }) => ({ keys, search_queries: searches }));
      const { lastInsertRowid } = this.db.prepare(
        "INSERT INTO requests(run_id, candidates, status) VALUES (?, ?, 'submitting')",
      ).run(runId, JSON.stringify(serialized));
      return { runId, id: Number(lastInsertRowid), ready };
    });
  }

  reserveSearch(queries, limit) {
    return this.transaction(() => {
      const activeQueries = this.db.prepare(`SELECT s.queries FROM search_requests AS s
        JOIN requests AS r ON r.id=s.request_id WHERE r.status IN (${active})`).all()
        .flatMap((batch) => JSON.parse(batch.queries).map((query) => query.toLowerCase()));
      if (queries.some((query) => activeQueries.includes(query.toLowerCase()))) {
        throw new Error("One of these searches is already in progress or awaiting review. Check Export history.");
      }
      const runId = Number(this.db.prepare("INSERT INTO runs(created) VALUES (?)").run(new Date().toISOString()).lastInsertRowid);
      const id = Number(this.db.prepare("INSERT INTO requests(run_id, candidates, status) VALUES (?, '[]', 'submitting')")
        .run(runId).lastInsertRowid);
      this.db.prepare("INSERT INTO search_requests(request_id, queries, limit_per_query) VALUES (?, ?, ?)")
        .run(id, JSON.stringify(queries), limit);
      return { runId, id };
    });
  }

  changeRequest(id, status, note = "", remoteId = null) {
    return this.db.prepare(`UPDATE requests SET status=?, note=?, remote_id=COALESCE(?, remote_id)
      WHERE id=? AND status IN (${active})`).run(status, note, remoteId, id).changes > 0;
  }

  pendingRequests() {
    return this.db.prepare("SELECT * FROM requests WHERE status='pending' ORDER BY id").all();
  }

  resolveRequest(id, remoteId) {
    const issue = this.db.prepare("SELECT id FROM requests WHERE id=? AND status IN ('submitting','unavailable')").get(id);
    if (!issue) throw new Error("This request no longer needs review.");
    const changed = remoteId
      ? this.changeRequest(id, "pending", "", remoteId)
      : this.changeRequest(id, "failed", "Released for manual retry.");
    if (!changed) throw new Error("This request changed. Refresh the history.");
  }

  completeRequest(id, data) {
    this.transaction(() => {
      const request = this.db.prepare(`SELECT * FROM requests WHERE id=? AND status IN (${active})`).get(id);
      if (!request) return;
      const search = this.db.prepare("SELECT queries FROM search_requests WHERE request_id=?").get(id);
      if (search) {
        this.saveSearchResults(request, JSON.parse(search.queries), data);
        return;
      }
      const remaining = new Map(requestCandidates(request).map((candidate) => [candidateQuery(candidate), candidate]));
      const save = this.db.prepare("INSERT INTO results(run_id, listing_id, record) VALUES (?, ?, ?)");
      for (const record of data.flat()) {
        if (!record || typeof record !== "object" || Array.isArray(record)) continue;
        const candidate = rowCandidate(record);
        if (!candidate) continue;
        const requested = [...remaining].filter(([query, item]) =>
          query === record.query || item.keys.some((key) => candidate.keys.includes(key)));
        if (!requested.length) continue;
        const keys = [...new Set([...candidate.keys, ...requested.flatMap(([, item]) => item.keys)])];
        const { id: listingId, added } = this.remember({ ...candidate, keys, details: listingDetails(record), record });
        if (added) {
          const searches = [...new Set(requested.flatMap(([, item]) => item.searches))];
          const output = searches.length ? { ...record, search_queries: searches.join("\n") } : record;
          save.run(request.run_id, listingId, JSON.stringify(output));
        }
        for (const [query] of requested) remaining.delete(query);
      }
      this.db.prepare("UPDATE requests SET status='complete', missing=?, note='' WHERE id=?").run(remaining.size, id);
    });
  }

  saveSearchResults(request, queries, data) {
    const save = this.db.prepare("INSERT INTO results(run_id, listing_id, record) VALUES (?, ?, ?)");
    const records = data.flat().filter((record) => record && typeof record === "object" && !Array.isArray(record));
    const categories = requestedMedicalCategories(queries);
    let duplicates = 0;
    let missing = 0;
    for (const record of records) {
      if (categories && !matchesMedicalCategory(record, categories)) continue;
      const candidate = rowCandidate(record);
      if (!candidate) {
        missing += 1;
        continue;
      }
      const query = typeof record.query === "string" && record.query.trim() ? record.query : queries.length === 1 ? queries[0] : "";
      const output = query ? { ...record, search_queries: query } : record;
      const { id, added } = this.remember({ ...candidate, details: listingDetails(output), record: output });
      if (!added) {
        duplicates += 1;
        continue;
      }
      save.run(request.run_id, id, JSON.stringify(output));
    }
    this.db.prepare("UPDATE search_requests SET returned=?, duplicates=? WHERE request_id=?")
      .run(records.length, duplicates, request.id);
    this.db.prepare("UPDATE requests SET status='complete', missing=?, note='' WHERE id=?").run(missing, request.id);
  }

  history() {
    const runs = this.db.prepare(`SELECT r.id, r.created,
      (SELECT count(*) FROM results WHERE run_id=r.id) AS saved FROM runs AS r ORDER BY r.id DESC`).all();
    const byRun = new Map(runs.map((run) => [run.id, {
      ...run, requested: 0, pending: 0, missing: 0, failed: 0, issues: [], notes: [],
    }]));
    for (const batch of this.db.prepare(`SELECT r.*, s.queries, s.limit_per_query, s.returned, s.duplicates
      FROM requests AS r LEFT JOIN search_requests AS s ON r.id=s.request_id ORDER BY r.id`).iterate()) {
      const run = byRun.get(batch.run_id);
      if (batch.queries) {
        run.search = {
          queries: JSON.parse(batch.queries), limit: batch.limit_per_query, returned: batch.returned, duplicates: batch.duplicates,
        };
      }
      const count = run.search?.queries.length ?? requestCandidates(batch).length;
      run.requested += count;
      run.missing += batch.missing;
      if (batch.note) run.notes.push(batch.note);
      if (batch.status === "pending") run.pending += count;
      if (batch.status === "failed") run.failed += count;
      if (batch.status === "submitting" || batch.status === "unavailable") {
        run.issues.push({ id: batch.id, count, remoteId: batch.remote_id, search: Boolean(batch.queries) });
      }
    }
    return [...byRun.values()];
  }

  count() {
    return this.db.prepare("SELECT count(*) AS count FROM listings").get().count;
  }

  library(query, page, country = "") {
    const needle = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    const searchFields = ["l.name", ...["category", "type", "city", "country", "address"]
      .map((field) => `json_extract(d.details, '$.${field}')`)];
    const countryMatch = `coalesce(nullif(lower(trim(json_extract(d.details, '$.country'))), ''),
      json_extract(d.details, '$.countryFilter')) = ?`;
    const subject = `FROM listings AS l LEFT JOIN listing_details AS d ON l.id=d.listing_id
      WHERE (${searchFields.map((field) => `${field} LIKE ? ESCAPE '\\'`).join(" OR ")}
      OR EXISTS (SELECT 1 FROM identifiers AS k WHERE k.listing_id=l.id AND k.key LIKE ? ESCAPE '\\'))
      ${country ? `AND ${countryMatch}` : ""}`;
    const filters = Array(searchFields.length + 1).fill(needle);
    if (country) filters.push(country.toLowerCase());
    const total = this.db.prepare(`SELECT count(*) AS count ${subject}`).get(...filters).count;
    const pageSize = 30;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const current = Math.max(1, Math.min(page ?? 1, pages));
    const raw = page == null ? ", (SELECT record FROM listing_records WHERE listing_id=l.id) AS raw" : "";
    const pagination = page == null ? [] : [pageSize, (current - 1) * pageSize];
    const rows = this.db.prepare(`SELECT l.id, l.name, d.details,
      (SELECT substr(key,10) FROM identifiers WHERE listing_id=l.id AND key LIKE 'place_id:%' ORDER BY key LIMIT 1) AS placeId,
      (SELECT substr(key,11) FROM identifiers WHERE listing_id=l.id AND key LIKE 'google_id:%' ORDER BY key LIMIT 1) AS googleId,
      (SELECT substr(key,5) FROM identifiers WHERE listing_id=l.id AND key LIKE 'cid:%' ORDER BY key LIMIT 1) AS cid${raw}
      ${subject} ORDER BY l.name COLLATE NOCASE, l.id ${pagination.length ? "LIMIT ? OFFSET ?" : ""}`)
      .all(...filters, ...pagination)
      .map(({ details, ...row }) => ({ ...row, details: details ? JSON.parse(details) : {} }));
    return { rows, total, pages, page: current };
  }

  libraryRecords(query, country) {
    return this.library(query, null, country).rows.map(({ name, placeId, googleId, cid, details, raw }) => {
      const { countryFilter, businessStatus, mapsUrl, ...fields } = details;
      return {
        name, place_id: placeId, google_id: googleId, cid,
        ...fields, business_status: businessStatus, location_link: mapsUrl,
        ...JSON.parse(raw || "{}"),
      };
    });
  }

  records(runId) {
    return this.db.prepare("SELECT record FROM results WHERE run_id=? ORDER BY listing_id").all(runId)
      .map(({ record }) => JSON.parse(record));
  }
}

let shared;
export function workspace() {
  return shared ??= new Workspace();
}
