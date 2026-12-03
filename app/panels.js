"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine, ChevronLeft, ChevronRight, Database, History, Info, MapPin, Search, Star, Upload, X,
} from "lucide-react";

export const number = (value) => new Intl.NumberFormat("en").format(value);

export function Modal({ title, description, onClose, children }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!ref.current.open) ref.current.showModal();
  }, []);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby="dialog-title" onCancel={(event) => {
      event.preventDefault();
      onClose();
    }} onClick={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div className="dialog-content">
        <div className="dialog-heading">
          <div><h2 id="dialog-title">{title}</h2>{description && <p>{description}</p>}</div>
          <button type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={19} /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Pagination({ page, pages, onChange }) {
  if (pages <= 1) return null;
  return <div className="pagination">
    <span>Page {page} of {pages}</span>
    <div>
      <button type="button" className="icon-button" aria-label="Previous page" disabled={page <= 1}
        onClick={() => onChange(page - 1)}><ChevronLeft size={18} /></button>
      <button type="button" className="icon-button" aria-label="Next page" disabled={page >= pages}
        onClick={() => onChange(page + 1)}><ChevronRight size={18} /></button>
    </div>
  </div>;
}

export function SavedListings({ library, query, country, downloadUrl, onQuery, onCountry, onPage, onImport, busy }) {
  const [selected, setSelected] = useState(null);
  return <section className="panel data-panel">
    <div className="panel-title spread"><div className="title-group"><span className="tile"><Database size={21} /></span>
      <div><h2>Listing library</h2><p>{number(library.total)} matching listings</p></div></div>
      <button type="button" className="button secondary" disabled={busy} onClick={onImport}><Upload size={17} /> Import previous export</button>
    </div>
    <div className="table-tools library-tools">
      <label className="table-search"><Search size={17} />
        <input value={query} onChange={(event) => onQuery(event.target.value)} placeholder="Search by name, category, location, or ID" aria-label="Search saved listings" />
      </label>
      <label className="library-country">Country
        <select value={country} onChange={(event) => onCountry(event.target.value)}>
          <option value="">All countries</option>
          <option value="kenya">Kenya</option>
          <option value="zimbabwe">Zimbabwe</option>
        </select>
      </label>
      {library.total > 0 &&
        <a className="button primary" href={downloadUrl} download><ArrowDownToLine size={17} /> Download filtered Excel</a>}
    </div>
    <div className="table-flow"><table className="listing-table">
      <thead><tr><th>Listing</th><th>Category</th><th>Location</th><th>Contact</th><th>Rating</th><th>Status</th></tr></thead>
      <tbody>{library.rows.map((row) => {
        const details = row.details || {};
        return <tr key={row.id}>
          <td className="listing-name"><button type="button" className="listing-open"
            aria-label={`View details for ${row.name || row.placeId || "this listing"}`}
            onClick={() => setSelected(row)}><span>{row.name || "Unnamed listing"}</span><Info size={14} /></button></td>
          <td>{details.category || details.type || <Missing />}</td>
          <td><Location details={details} /></td>
          <td><Contact details={details} /></td>
          <td><Rating details={details} /></td>
          <td><BusinessStatus value={details.businessStatus} /></td>
        </tr>;
      })}
      {!library.rows.length && <tr><td colSpan={6}>No saved listings match this search.</td></tr>}</tbody>
    </table></div>
    <Pagination page={library.page} pages={library.pages} onChange={onPage} />
    {selected && <ListingDetail row={selected} onClose={() => setSelected(null)} />}
  </section>;
}

function Missing() {
  return <span className="listing-missing" aria-label="Unavailable">—</span>;
}

function Location({ details }) {
  const region = [details.city, details.country].filter(Boolean).join(", ");
  if (!region && !details.address) return <Missing />;
  return <>
    {region && <span className="listing-region">{region}</span>}
    {details.address && <small className="listing-address" title={details.address}>{details.address}</small>}
  </>;
}

function webAddress(value) {
  if (!value) return null;
  const normalized = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?=[:/?#]|$)/i.test(value) ? `https://${value}` : value;
  try {
    const url = new URL(normalized);
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function Contact({ details, full = false }) {
  const website = webAddress(details.website);
  const phone = details.phone?.replace(/[^+\d]/g, "");
  if (!details.phone && !website) return <Missing />;
  return <div className="listing-contact">
    {details.phone && (/^\+?\d{5,}$/.test(phone)
      ? <a href={`tel:${phone}`}>{details.phone}</a> : <span>{details.phone}</span>)}
    {website && <a href={website.href} target="_blank" rel="noreferrer" title={website.href}>
      {full ? website.href : website.hostname.replace(/^www\./, "")}
    </a>}
  </div>;
}

function Rating({ details }) {
  if (details.rating == null && details.reviews == null) return <Missing />;
  return <>
    {details.rating != null && <span className="listing-rating"><Star size={14} /> {details.rating.toFixed(1)}</span>}
    {details.reviews != null && <small className="review-count">
      {number(details.reviews)} {details.reviews === 1 ? "review" : "reviews"}
    </small>}
  </>;
}

const businessStatuses = {
  OPERATIONAL: ["Operational", "new"],
  CLOSED_TEMPORARILY: ["Temporarily closed", "progress"],
  CLOSED_PERMANENTLY: ["Permanently closed", "closed"],
};

function BusinessStatus({ value }) {
  if (!value) return <Missing />;
  const label = businessStatuses[value.toUpperCase()];
  return <span className={`status-pill business-status ${label?.[1] || ""}`}>{label?.[0] || value}</span>;
}

function ListingDetail({ row, onClose }) {
  const details = row.details || {};
  const maps = webAddress(details.mapsUrl);
  return <Modal title={row.name || "Listing details"} onClose={onClose}>
    <dl className="listing-detail">
      <div><dt>Category</dt><dd>{details.category || details.type || <Missing />}
        {details.category && details.type && details.category !== details.type && <small>{details.type}</small>}</dd></div>
      <div><dt>Business status</dt><dd><BusinessStatus value={details.businessStatus} /></dd></div>
      <div><dt>Location</dt><dd><Location details={details} /></dd></div>
      <div><dt>Contact</dt><dd><Contact details={details} full /></dd></div>
      <div><dt>Rating</dt><dd><Rating details={details} /></dd></div>
      {row.placeId && <div><dt>Google Place ID</dt><dd><code>{row.placeId}</code></dd></div>}
      {row.googleId && <div><dt>Google feature ID</dt><dd><code>{row.googleId}</code></dd></div>}
      {row.cid && <div><dt>Google CID</dt><dd><code>{row.cid}</code></dd></div>}
    </dl>
    <div className="dialog-actions">
      {maps && <a className="button secondary" href={maps.href} target="_blank" rel="noreferrer"><MapPin size={17} /> Open Google Maps</a>}
      <button type="button" className="button primary" onClick={onClose}>Done</button>
    </div>
  </Modal>;
}

function runState(run) {
  if (run.issues.length) return ["Needs review", "repeat"];
  if (run.pending) return ["In progress", "progress"];
  if (run.failed) return ["Finished with errors", "repeat"];
  if (run.missing) return [run.search ? "Some listings lacked IDs" : "Some IDs unresolved", "repeat"];
  return ["Complete", "new"];
}

export function ExportHistory({ runs, busy, onCollect, onResolve }) {
  return <section className="panel data-panel">
    <div className="panel-title spread"><div className="title-group"><span className="tile blue"><History size={21} /></span>
      <div><h2>Export runs</h2><p>Check pending requests and download saved Excel files.</p></div></div>
      <button type="button" className="button secondary" disabled={busy || !runs.some((run) => run.pending)}
        onClick={onCollect}><History size={17} /> Check pending</button>
    </div>
    {!runs.length ? <div className="history-empty"><span className="preview-symbol"><History size={25} /></span>
      <h3>No export runs yet</h3><p>New runs appear here after you fetch listings.</p></div>
      : <div className="table-flow"><table><thead><tr><th>Run</th><th>Request</th><th>Newly saved</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>{runs.map((run) => {
          const [label, state] = runState(run);
          const date = new Intl.DateTimeFormat("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" });
          return <tr key={run.id}><td><strong>Run {run.id}</strong><small>{date.format(new Date(run.created))} EAT</small></td>
            <td>{number(run.requested)} {run.search ? (run.requested === 1 ? "search" : "searches") : "IDs"}
              {run.search && <small title={run.search.queries.join("\n")}>{number(run.search.limit)} results per search</small>}
            </td><td>{number(run.saved)}
              {run.search && !run.pending && !run.issues.length && !run.failed && <small>
                {number(run.search.returned)} returned · {number(run.search.duplicates)} duplicates skipped
              </small>}
            </td><td><span className={`status-pill ${state}`}>{label}</span>
              {(run.notes[0] || run.missing > 0) && <small>{run.notes[0] || (run.search
                ? `${number(run.missing)} listings had no usable ID.` : `${number(run.missing)} IDs returned no matching listing.`)}</small>}
            </td><td className="run-actions">
              {run.saved > 0 && <a className="button secondary small" href={`/api/workspace?download=${run.id}`} download>
                <ArrowDownToLine size={16} /> Save Excel</a>}
              {run.issues.map((issue) => <button type="button" key={issue.id} className="button text small"
                onClick={() => onResolve(issue)} disabled={busy}>Resolve batch {issue.id}</button>)}
            </td></tr>;
        })}</tbody></table></div>}
  </section>;
}

export function ImportHistory({ files }) {
  const date = new Intl.DateTimeFormat("en-KE", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Nairobi" });
  return <section className="panel data-panel">
    <div className="panel-title"><span className="tile"><Upload size={21} /></span>
      <div><h2>Imported files</h2><p>Download the original Excel or CSV with all its columns.</p></div>
    </div>
    <div className="table-flow"><table><thead><tr><th>File</th><th>Import result</th><th>Download</th></tr></thead>
      <tbody>{files.map((file) => <tr key={file.id}>
        <td><strong>{file.name}</strong><small>{date.format(new Date(file.created))} EAT</small></td>
        <td>{number(file.added)} added · {number(file.existing)} already saved
          {file.skipped > 0 && <small>{number(file.skipped)} rows had no usable ID</small>}</td>
        <td><a className="button secondary small" href={`/api/workspace?downloadImport=${file.id}`} download>
          <ArrowDownToLine size={16} /> Download original</a></td>
      </tr>)}
      {!files.length && <tr><td colSpan={3}>No imported files have been archived yet.</td></tr>}</tbody>
    </table></div>
  </section>;
}
