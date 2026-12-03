import ExcelJS from "exceljs";
import { Readable } from "node:stream";
import { pastedCandidates, rowCandidate } from "./identifiers.js";
import { detailHeaders, listingDetails } from "./listing-details.js";

const identifierColumns = ["place_id", "google_id", "cid"];
const outscraperColumns = [
  "query", "name", "name_for_emails", "subtypes", "category", "type", "phone", "website", "address",
  "street", "city", "county", "state", "state_code", "postal_code", "country", "country_code",
  "latitude", "longitude", "h3", "time_zone", "plus_code", "area_service", "rating", "reviews",
  "reviews_link", "reviews_tags", "reviews_per_score", "reviews_per_score_1", "reviews_per_score_2",
  "reviews_per_score_3", "reviews_per_score_4", "reviews_per_score_5", "photos_count", "photo",
  "street_view", "logo", "located_in", "located_google_id", "business_status", "working_hours",
  "working_hours_csv_compatible", "other_hours", "popular_times", "typical_time_spent", "range",
  "prices", "reservation_links", "booking_appointment_link", "menu_link", "order_links", "about",
  "description", "posts", "verified", "owner_id", "owner_title", "owner_link", "location_link",
  "location_reviews_link", "place_id", "google_id", "cid", "kgmid", "reviews_id",
];
const standardHeaders = new Set([...outscraperColumns, ...detailHeaders]);

function valueOf(cell) {
  const value = cell?.value;
  if (value == null || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (value.result != null) return value.result instanceof Date ? value.result.toISOString() : value.result;
  if (Array.isArray(value.richText)) return value.richText.map(({ text }) => text).join("");
  if (typeof value.text === "string") return value.text;
  return null;
}

export async function parseFile(file) {
  if (file.size > 40 * 1024 * 1024) throw new Error("Choose a file smaller than 40 MB.");
  const ext = file.name.split(".").at(-1)?.toLowerCase();
  if (ext === "txt") return { candidates: pastedCandidates(await file.text()), skipped: 0 };
  if (!["xlsx", "csv"].includes(ext)) throw new Error("Choose an XLSX, CSV, or text file.");
  const book = new ExcelJS.Workbook();
  const content = Buffer.from(await file.arrayBuffer());
  try {
    if (ext === "csv") await book.csv.read(Readable.from([content]), { map: (value) => value });
    else await book.xlsx.load(content);
  } catch {
    throw new Error("This file could not be read. Check its format and try again.");
  }
  const candidates = [];
  let skipped = 0;
  let found = false;
  for (const sheet of book.worksheets) {
    const columns = new Map();
    sheet.getRow(1).eachCell((cell, column) => {
      const header = String(valueOf(cell) ?? "").replace(/^\uFEFF/, "").trim();
      const normalized = header.toLowerCase().replace(/[\s-]+/g, "_");
      if (header) columns.set(standardHeaders.has(normalized) ? normalized : header, column);
    });
    if (!identifierColumns.some((key) => columns.has(key))) continue;
    found = true;
    sheet.eachRow((row, number) => {
      if (number === 1) return;
      const values = Object.fromEntries(
        [...columns].map(([key, column]) => [key, valueOf(row.getCell(column))]),
      );
      const candidate = rowCandidate(values);
      if (candidate) candidates.push({ ...candidate, details: listingDetails(values), record: values });
      else skipped += 1;
    });
  }
  if (!found) throw new Error("The file needs a place_id, google_id, or cid column.");
  return { candidates, skipped, contents: content };
}

function spreadsheetValue(value, key) {
  if (value == null) return null;
  if (typeof value === "number" && ![...identifierColumns, "phone", "postal_code"].includes(key)) return value;
  if (typeof value === "boolean") return value;
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return text.replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F]/g, "").slice(0, 32767);
}

export async function makeWorkbook(records, sheetName = "New listings") {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet(sheetName, { views: [{ state: "frozen", xSplit: 1, ySplit: 1 }] });
  const recordFields = new Set(records.flatMap(Object.keys));
  const fields = [...new Set([...outscraperColumns, ...recordFields])];
  sheet.columns = fields.map((key) => ({
    header: key, width: ["name", "place_id", "google_id", "address", "full_address", "website", "search_queries"].includes(key)
      ? 38 : Math.max(14, Math.min(27, key.length + 4)),
  }));
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: records.length + 1, column: fields.length } };
  sheet.getRow(1).height = 23;
  sheet.getRow(1).eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF173E38" } };
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.alignment = { vertical: "middle" };
  });
  for (const record of records) {
    const values = {
      ...record,
      query: record.query || record.search_queries,
      address: record.address || record.full_address,
      website: record.website || record.site,
    };
    const row = sheet.addRow(fields.map((key) => spreadsheetValue(values[key], key)));
    if (typeof record.search_queries === "string" && record.search_queries) {
      row.height = Math.min(90, 17 * record.search_queries.split("\n").length);
      row.getCell(fields.indexOf("search_queries") + 1).alignment = { vertical: "top", wrapText: true };
    }
  }
  return book.xlsx.writeBuffer();
}
