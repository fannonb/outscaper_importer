import { candidateQuery } from "./identifiers.js";

const outscraperUrl = "https://api.outscraper.cloud";
const waitStates = ["pending", "running", "processing", "in progress"];

class ProviderError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(path, key, payload) {
  let response;
  try {
    response = await fetch(`${outscraperUrl}${path}`, {
      method: payload ? "POST" : "GET",
      headers: { Accept: "application/json", ...(payload && { "Content-Type": "application/json" }), "X-API-KEY": key },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: AbortSignal.timeout(35000),
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    throw new ProviderError("Outscraper could not be reached. Check your connection.");
  }
  if (response.status === 204) return { status: "Failure" };
  if (!response.ok) {
    const issues = {
      400: "rejected the request. Check the API key and request parameters",
      401: "rejected the API key",
      402: "requires attention to account billing",
      403: "denied access. Check the key and enabled services",
      404: "could not find the request",
      422: "rejected the request parameters",
      429: "reported a usage limit",
    };
    throw new ProviderError(`Outscraper ${issues[response.status] || "returned an error"} (HTTP ${response.status}).`, response.status);
  }
  try {
    const body = await response.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
    return body;
  } catch {
    throw new ProviderError("Outscraper returned an unreadable response.");
  }
}

export async function checkConnection(key) {
  const profile = await request("/profile/balance", key);
  if (typeof profile.account_status !== "string" && typeof profile.balance !== "number") {
    throw new Error("Outscraper returned an unexpected account response.");
  }
}

function applyResponse(index, id, result) {
  const status = String(result.status || "").toLowerCase();
  if (["success", "completed"].includes(status) && Array.isArray(result.data)) {
    index.completeRequest(id, result.data);
  } else if (["failure", "failed", "error"].includes(status)) {
    index.changeRequest(id, "failed", "Outscraper reported that the request failed.");
  } else if (!waitStates.includes(status)) {
    throw new ProviderError("Outscraper returned an unrecognized request status.");
  }
  return status;
}

async function submitBatch(index, id, key, payload) {
  let accepted = false;
  try {
    const result = await request("/google-maps-search", key, { ...payload, async: true });
    if (typeof result.id === "string" && result.id) {
      index.changeRequest(id, "pending", "", result.id);
      accepted = true;
    }
    const status = applyResponse(index, id, result);
    if (waitStates.includes(status) && !accepted) throw new ProviderError("Outscraper did not return a request ID.");
    if (["failure", "failed", "error"].includes(status)) {
      return { accepted, error: "Outscraper reported that the request failed." };
    }
    return { accepted: true, error: "" };
  } catch (failure) {
    if ([400, 401, 402, 403, 404, 405, 413, 422, 429].includes(failure.status)) {
      index.changeRequest(id, "failed", failure.message);
      return { accepted, error: failure.message };
    }
    const error = `${failure.message} Check Export history before retrying.`;
    index.changeRequest(id, accepted ? "pending" : "submitting", error);
    return { accepted, error };
  }
}

export async function startSearch(index, key, queries, limit) {
  const { runId, id } = index.reserveSearch(queries, limit);
  const result = await submitBatch(index, id, key, { query: queries, limit, dropDuplicates: true });
  return { runId, submitted: result.accepted ? queries.length : 0, error: result.error };
}

export async function startRun(index, key, candidates) {
  const planned = index.preview(candidates).rows.filter(({ status }) => status === "new");
  let runId = null;
  let submitted = 0;
  let error = "";
  for (let start = 0; start < planned.length; start += 25) {
    const batch = index.reserve(runId, planned.slice(start, start + 25).map(({ candidate }) => candidate));
    if (!batch.ready.length) continue;
    runId = batch.runId;
    const result = await submitBatch(index, batch.id, key, {
      query: batch.ready.map(candidateQuery), limit: 1, dropDuplicates: false,
    });
    if (result.accepted) submitted += batch.ready.length;
    error = result.error;
    if (error) break;
  }
  return { runId, submitted, error };
}

export async function collect(index, key) {
  let checked = 0;
  for (const batch of index.pendingRequests()) {
    try {
      const result = await request(`/requests/${encodeURIComponent(batch.remote_id)}`, key);
      applyResponse(index, batch.id, result);
      checked += 1;
    } catch (failure) {
      if ([404, 410].includes(failure.status)) {
        index.changeRequest(batch.id, "unavailable", "The result was unavailable. Check the request in Outscraper before retrying.");
        continue;
      }
      return { checked, error: failure.message };
    }
  }
  return { checked, error: "" };
}
