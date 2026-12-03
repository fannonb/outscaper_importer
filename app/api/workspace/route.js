import { workspace } from "../../../lib/workspace.js";
import { pastedCandidates, validatedCandidates } from "../../../lib/identifiers.js";
import { checkConnection, collect, startRun, startSearch } from "../../../lib/providers.js";
import { makeWorkbook, parseFile } from "../../../lib/spreadsheets.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noCache = { "Cache-Control": "no-store" };
const countryLabels = new Map([["kenya", "Kenya"], ["zimbabwe", "Zimbabwe"]]);

function reply(body, status = 200) {
  return Response.json(body, { status, headers: noCache });
}

function sameOrigin(request) {
  const origin = request.headers.get("origin");
  if (!origin) return request.headers.get("sec-fetch-site") !== "cross-site";
  try {
    return new URL(origin).host === request.headers.get("host") && request.headers.get("sec-fetch-site") !== "cross-site";
  } catch {
    return false;
  }
}

function apiKey(value) {
  const key = (typeof value === "string" && value.trim()) || process.env.OUTSCRAPER_API_KEY;
  if (!key) throw new Error("Add your Outscraper API key before continuing.");
  if (key.length > 1024 || /[\x00-\x20\x7f]/.test(key)) throw new Error("Check the Outscraper API key.");
  return key;
}

function snapshot(index) {
  return {
    saved: index.count(), runs: index.history(), imports: index.importedFiles(),
    configured: { outscraper: Boolean(process.env.OUTSCRAPER_API_KEY) },
  };
}

async function excelDownload(rows, filename, sheetName) {
  const excel = await makeWorkbook(rows, sheetName);
  return new Response(new Uint8Array(excel), {
    headers: {
      ...noCache,
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}

export async function GET(request) {
  if (!sameOrigin(request)) return reply({ error: "Open the local Listing Export workspace to continue." }, 403);
  const params = new URL(request.url).searchParams;
  const index = workspace();
  if (params.has("downloadImport")) {
    const id = Number(params.get("downloadImport"));
    const file = Number.isSafeInteger(id) && id > 0 ? index.importedFile(id) : null;
    if (!file) return reply({ error: "This imported file could not be found." }, 404);
    const csv = file.name.toLowerCase().endsWith(".csv");
    const encodedName = encodeURIComponent(file.name).replace(/['()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    return new Response(file.contents, {
      headers: {
        ...noCache,
        "Content-Type": csv ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="listing-import.${csv ? "csv" : "xlsx"}"; filename*=UTF-8''${encodedName}`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  if (params.has("download")) {
    const id = Number(params.get("download"));
    if (!Number.isSafeInteger(id) || id < 1) return reply({ error: "Choose an export run." }, 400);
    const rows = index.records(id);
    if (!rows.length) return reply({ error: "This run has no newly saved listings." }, 404);
    return excelDownload(rows, `listings-run-${id}.xlsx`);
  }
  if (params.has("library") || params.has("downloadLibrary")) {
    const country = (params.get("country") || "").trim().toLowerCase();
    if (country && !countryLabels.has(country)) return reply({ error: "Choose Kenya, Zimbabwe, or all countries." }, 400);
    const query = (params.get("q") || "").trim().slice(0, 240);
    if (params.has("downloadLibrary")) {
      const rows = index.libraryRecords(query, country);
      if (!rows.length) return reply({ error: "No saved listings match these filters." }, 404);
      const filename = country ? `saved-listings-${country}.xlsx` : "saved-listings.xlsx";
      return excelDownload(rows, filename, countryLabels.get(country) || "Saved listings");
    }
    const page = Number(params.get("page")) || 1;
    return reply(index.library(query, Math.max(1, Math.trunc(page)), country));
  }
  return reply(snapshot(index));
}

export async function POST(request) {
  if (!sameOrigin(request)) return reply({ error: "Open the local Listing Export workspace to continue." }, 403);
  const index = workspace();
  try {
    if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File) || !file.size) throw new Error("Choose a listing file first.");
      const { candidates, skipped, contents } = await parseFile(file);
      if (form.get("action") === "import") {
        const original = contents && { name: file.name, contents, skipped };
        return reply({ ...index.import(candidates, original), skipped, ...snapshot(index) });
      }
      return reply({ ...index.preview(validatedCandidates(candidates)), skipped });
    }
    const body = await request.json();
    switch (body.action) {
      case "check-connection":
        await checkConnection(apiKey(body.key));
        return reply({ connected: true });
      case "paste": {
        if (typeof body.text !== "string" || body.text.length > 2000000) throw new Error("Enter a list of place IDs.");
        return reply(index.preview(validatedCandidates(pastedCandidates(body.text))));
      }
      case "preview":
        return reply(index.preview(validatedCandidates(body.candidates)));
      case "search": {
        const queries = Array.isArray(body.queries)
          ? [...new Map(body.queries.filter((item) => typeof item === "string").map((item) => item.trim())
            .filter(Boolean).map((item) => [item.toLowerCase(), item])).values()]
          : [];
        if (!queries.length || queries.length > 250 || queries.some((item) => item.length > 250)) {
          throw new Error("Choose 1–250 searches of up to 250 characters each.");
        }
        if (!Number.isInteger(body.limit) || body.limit < 1 || body.limit > 500) {
          throw new Error("Choose between 1 and 500 results per search.");
        }
        const run = await startSearch(index, apiKey(body.key), queries, body.limit);
        return reply({ run, ...snapshot(index) });
      }
      case "start": {
        const run = await startRun(index, apiKey(body.key), validatedCandidates(body.candidates));
        return reply({ run, ...snapshot(index) });
      }
      case "collect": {
        const collection = await collect(index, apiKey(body.key));
        return reply({ collection, ...snapshot(index) });
      }
      case "resolve": {
        if (!Number.isSafeInteger(body.id) || body.id < 1) throw new Error("Choose a blocked request.");
        if (!body.release && (typeof body.remoteId !== "string" || !/^[a-z0-9_-]{4,160}$/i.test(body.remoteId))) {
          throw new Error("Enter the request ID from Outscraper.");
        }
        index.resolveRequest(body.id, body.release ? null : body.remoteId);
        return reply(snapshot(index));
      }
      default:
        return reply({ error: "Choose a workspace action." }, 400);
    }
  } catch (error) {
    return reply({ error: error.message || "The workspace could not finish the action." }, 400);
  }
}
