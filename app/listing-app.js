"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, KeyRound, MapPin, Search, Upload } from "lucide-react";
import { ExportHistory, ImportHistory, Modal, SavedListings, number } from "./panels.js";
import { medicalCategories } from "../lib/medical-categories.js";

const emptyLibrary = { rows: [], total: 0, page: 1, pages: 1 };
const destinations = { Kenya: "Nairobi", Zimbabwe: "Harare" };

async function request(search = "", body) {
  const json = body && !(body instanceof FormData);
  const response = await fetch(`/api/workspace${search}`, {
    method: body ? "POST" : "GET",
    headers: json ? { "Content-Type": "application/json" } : undefined,
    body: json ? JSON.stringify(body) : body,
    cache: "no-store",
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The workspace request failed.");
  return result;
}

export default function ListingApp({ initial }) {
  const [snapshot, setSnapshot] = useState(initial);
  const [view, setView] = useState("search");
  const [chosen, setChosen] = useState(medicalCategories);
  const [country, setCountry] = useState("Kenya");
  const [countryChoice, setCountryChoice] = useState("Kenya");
  const [city, setCity] = useState("Nairobi");
  const [limit, setLimit] = useState("50");
  const [key, setKey] = useState("");
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [runId, setRunId] = useState(null);
  const [library, setLibrary] = useState(emptyLibrary);
  const [libraryCountry, setLibraryCountry] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const files = useRef(null);
  const locked = useRef(false);
  const hasKey = Boolean(key || snapshot.configured.outscraper);
  const pending = snapshot.runs.some((run) => run.pending);
  const currentRun = snapshot.runs.find((run) => run.id === runId);
  const libraryFilters = new URLSearchParams({ country: libraryCountry, q: query }).toString();

  const perform = useCallback(async (work) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (error) {
      setNotice({ error: true, text: error.message });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }, []);

  const collect = useCallback(() => {
    if (!hasKey) {
      setDialog({ type: "key" });
      return;
    }
    return perform(async () => {
      const result = await request("", { action: "collect", key });
      setSnapshot(result);
      if (result.collection.error) throw new Error(result.collection.error);
    });
  }, [key, hasKey, perform]);

  useEffect(() => {
    if (!hasKey || !pending || notice?.error) return;
    const timer = setInterval(collect, 8000);
    return () => clearInterval(timer);
  }, [collect, hasKey, pending, notice?.error]);

  useEffect(() => {
    if (view !== "saved") return;
    let current = true;
    request(`?library=1&page=${page}&${libraryFilters}`)
      .then((result) => { if (current) setLibrary(result); })
      .catch((error) => { if (current) setNotice({ error: true, text: error.message }); });
    return () => { current = false; };
  }, [view, page, libraryFilters, snapshot.saved]);

  useEffect(() => {
    if (view !== "exports") return;
    let current = true;
    request()
      .then(({ imports }) => {
        if (current) setSnapshot((previous) => ({ ...previous, imports }));
      })
      .catch((error) => { if (current) setNotice({ error: true, text: error.message }); });
    return () => { current = false; };
  }, [view]);

  function search(event) {
    event.preventDefault();
    const cities = [...new Map(city.split(",").map((value) => value.trim()).filter(Boolean)
      .map((value) => [value.toLowerCase(), value])).values()];
    if (!cities.length || !country.trim() || !chosen.length) return;
    if (!hasKey) {
      setDialog({ type: "key" });
      return;
    }
    perform(async () => {
      const queries = cities.flatMap((place) => chosen.map((category) => `${category}, ${place}, ${country.trim()}`));
      const result = await request("", { action: "search", queries, limit: Number(limit), key });
      setSnapshot(result);
      setRunId(result.run.runId);
      if (result.run.error) throw new Error(result.run.error);
    });
  }

  function importFiles(event) {
    const selected = [...event.target.files];
    event.target.value = "";
    if (!selected.length) return;
    perform(async () => {
      const report = [];
      for (const file of selected) {
        const form = new FormData();
        form.set("file", file);
        form.set("action", "import");
        try {
          const result = await request("", form);
          setSnapshot(result);
          if (view === "saved") setLibrary(await request(`?library=1&page=${page}&${libraryFilters}`));
          report.push(`${file.name} — ${number(result.added)} added, ${number(result.existing)} already saved${result.skipped ? `, ${result.skipped} missing IDs` : ""}.`);
        } catch (error) {
          report.push(`${file.name} — ${error.message}`);
        }
      }
      setNotice({ text: report.join("\n") });
    });
  }

  function resolve(event) {
    event.preventDefault();
    const remoteId = String(new FormData(event.currentTarget).get("remoteId") || "").trim();
    const release = event.nativeEvent.submitter?.value === "release";
    if (release && !window.confirm("Release this batch only after checking its status in Outscraper. Continue?")) return;
    perform(async () => {
      setSnapshot(await request("", { action: "resolve", id: dialog.issue.id, remoteId, release }));
      setDialog(null);
    });
  }

  return <div className="extractor">
    <header className="extractor-header">
      <div className="extractor-wrap extractor-bar">
        <div className="extractor-brand"><span className="brand-mark"><MapPin size={22} /></span> Listing Export</div>
        <div className="extractor-submit">
          {hasKey && <button type="button" className="button secondary" disabled={busy} onClick={() => perform(async () => {
            await request("", { action: "check-connection", key });
            setNotice({ text: "Outscraper accepted your API key. Connection verified." });
          })}>Test connection</button>}
          <button type="button" className="button secondary" onClick={() => setDialog({ type: "key" })}>
            <KeyRound size={16} /> {hasKey ? "Change API key" : "Add Outscraper API key"}
          </button>
        </div>
      </div>
    </header>
    <main className="extractor-wrap extractor-main">
      <div className="extractor-intro">
        <div><h1>Healthcare listings</h1><p>Search with Outscraper and export listings you haven’t saved yet.</p></div>
        <button type="button" className="button secondary" disabled={busy} onClick={() => files.current.click()}>
          <Upload size={17} /> Import Excel or CSV
        </button>
      </div>
      <input ref={files} type="file" className="file-input" tabIndex={-1} aria-label="Import listing files"
        accept=".xlsx,.csv" multiple onChange={importFiles} />
      <nav className="extractor-nav" aria-label="Workspace">
        {[["search", "Search"], ["saved", `Saved listings (${number(snapshot.saved)})`], ["exports", "Downloads"]].map(([id, label]) =>
          <button key={id} type="button" className="button secondary" aria-current={view === id ? "page" : undefined}
            onClick={() => setView(id)}>{label}</button>)}
      </nav>

      {notice && <p className={`extractor-notice${notice.error ? " extractor-error" : ""}`}
        role={notice.error ? "alert" : "status"}>{notice.text}</p>}

      {view === "search" && <>
        <form className="panel extractor-form" onSubmit={search}>
          <fieldset disabled={busy}>
            <legend>Categories</legend>
            <div className="extractor-categories">{medicalCategories.map((category) =>
              <label key={category}>
                <input type="checkbox" checked={chosen.includes(category)} onChange={(event) => {
                  const checked = event.target.checked;
                  setChosen((previous) => checked ? [...previous, category] : previous.filter((item) => item !== category));
                }} /> {category}
              </label>)}</div>
          </fieldset>
          <div className="extractor-fields">
            <label>Country<select value={countryChoice} onChange={(event) => {
              const next = event.target.value;
              setCountryChoice(next);
              setCountry(next === "other" ? "" : next);
              setCity(destinations[next] || "");
            }}>
              {Object.keys(destinations).map((name) => <option key={name}>{name}</option>)}
              <option value="other">Other country</option>
            </select></label>
            {countryChoice === "other" && <label>Country name<input value={country} onChange={(event) => setCountry(event.target.value)}
              maxLength={80} required /></label>}
            <label>City or cities<input value={city} onChange={(event) => setCity(event.target.value)}
              maxLength={240} placeholder="Separate cities with commas" required /></label>
            <label>Results per category<input type="number" min="1" max="500" required value={limit}
              onChange={(event) => setLimit(event.target.value)} /></label>
          </div>
          <div className="extractor-submit">
            <button type="submit" className="button primary" disabled={busy || !chosen.length}>
              <Search size={17} /> {busy ? "Working…" : "Find new listings"}
            </button>
            <p>Saved listings are skipped before export. Outscraper may charge for results it returns.</p>
          </div>
        </form>
        {currentRun && <section className="panel extractor-result" aria-live="polite">
          <div>
            <h2>{currentRun.pending ? "Search in progress" : currentRun.issues.length ? "Search needs review" :
              currentRun.failed ? "Search failed" : `${number(currentRun.saved)} new listings`}</h2>
            {currentRun.pending ? <p>{hasKey ? "Results will appear here automatically." : "Add the API key to check this search."}</p>
              : currentRun.search && !currentRun.failed && !currentRun.issues.length &&
                <p>{number(currentRun.search.duplicates)} already saved or repeated.</p>}
          </div>
          {currentRun.saved > 0 &&
            <a className="button primary" href={`/api/workspace?download=${currentRun.id}`} download><Download size={17} /> Download Excel</a>}
          {currentRun.issues.length > 0 &&
            <button type="button" className="button secondary" onClick={() => setView("exports")}>Review downloads</button>}
        </section>}
      </>}
      {view === "saved" && <SavedListings library={library} query={query}
        country={libraryCountry} onCountry={(value) => { setLibraryCountry(value); setPage(1); }}
        downloadUrl={`/api/workspace?downloadLibrary=1&${libraryFilters}`}
        onQuery={(value) => { setQuery(value); setPage(1); }} onPage={setPage}
        onImport={() => files.current.click()} busy={busy} />}
      {view === "exports" && <>
        <ImportHistory files={snapshot.imports || []} />
        <ExportHistory runs={snapshot.runs} busy={busy} onCollect={collect}
          onResolve={(issue) => setDialog({ type: "resolve", issue })} />
      </>}
    </main>
    {dialog?.type === "key" && <Modal title="Outscraper API key" description="The key stays in this page until you reload or close it." onClose={() => setDialog(null)}>
      <form className="extractor-form" onSubmit={(event) => {
        event.preventDefault();
        setKey(String(new FormData(event.currentTarget).get("key") || "").trim());
        setNotice(null);
        setDialog(null);
      }}>
        <label>API key<input name="key" type="password" autoComplete="off" required defaultValue={key} /></label>
        <button type="submit" className="button primary">Use key</button>
      </form>
    </Modal>}
    {dialog?.type === "resolve" && <Modal title="Review request" description="Look up the request in Outscraper before you retry the search." onClose={() => setDialog(null)}>
      <form className="extractor-form" onSubmit={resolve}>
        <label>Outscraper request ID<input name="remoteId" defaultValue={dialog.issue.remoteId || ""} /></label>
        <div className="extractor-submit">
          <button type="submit" className="button primary" disabled={busy}>Track request</button>
          <button type="submit" className="button secondary" disabled={busy} value="release">Release for retry</button>
        </div>
        {notice?.error && <p role="alert">{notice.text}</p>}
      </form>
    </Modal>}
  </div>;
}
