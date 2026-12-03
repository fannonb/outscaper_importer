const fields = ["place_id", "google_id", "cid"];
const placeId = /^[A-Za-z0-9_-]{12,}$/;
const featureId = /^0x[0-9a-f]{1,16}:0x[0-9a-f]{1,16}$/i;
const decimal = /^[0-9]{1,20}$/;
const maxCid = 2n ** 64n - 1n;

export function identifierKeys(kind, input) {
  if (input == null) return [];
  const value = String(input).trim();
  if (kind === "place_id") {
    const id = value.replace(/^places\//, "");
    return placeId.test(id) && !/^\d+$/.test(id) ? [`place_id:${id}`] : [];
  }
  if (kind === "google_id" && featureId.test(value)) {
    const [first, second] = value.split(":").map(BigInt);
    return [`google_id:0x${first.toString(16)}:0x${second.toString(16)}`, `cid:${second}`];
  }
  if (kind === "cid" && decimal.test(value)) {
    if (typeof input === "number" && input >= 1e15) return [];
    const cid = BigInt(value);
    return cid > 0n && cid <= maxCid ? [`cid:${cid}`] : [];
  }
  return [];
}

export function rowCandidate(row) {
  const keys = [...new Set(fields.flatMap((field) => identifierKeys(field, row[field])))];
  return keys.length ? { keys, name: String(row.name ?? ""), searches: [] } : null;
}

export function candidateQuery(candidate) {
  const key = candidate.keys[0];
  return key.slice(key.indexOf(":") + 1);
}

export function pastedCandidates(text) {
  const candidates = [];
  const invalid = [];
  for (const value of text.split(/[\s,;]+/).filter(Boolean)) {
    const index = value.indexOf(":");
    const prefix = value.slice(0, index).toLowerCase();
    let keys;
    if (index >= 0 && fields.includes(prefix)) {
      keys = identifierKeys(prefix, value.slice(index + 1));
    } else if (featureId.test(value)) {
      keys = identifierKeys("google_id", value);
    } else if (decimal.test(value)) {
      keys = identifierKeys("cid", value);
    } else {
      keys = /^(places\/|[A-Z])/.test(value) ? identifierKeys("place_id", value) : [];
    }
    if (keys.length) candidates.push({ keys, name: "", searches: [] });
    else invalid.push(value);
  }
  if (invalid.length) throw new Error(`Expected listing IDs. Check: ${invalid.slice(0, 3).join(", ").slice(0, 120)}`);
  if (!candidates.length) throw new Error("Enter at least one listing ID.");
  return candidates;
}

export function validatedCandidates(items) {
  if (!Array.isArray(items) || items.length > 25000) {
    throw new Error("Compare up to 25,000 candidate rows at a time.");
  }
  return items.map((item) => {
    if (!Array.isArray(item?.keys) || item.keys.length > 12) throw new Error("A candidate is missing its listing ID.");
    const keys = [...new Set(item.keys.flatMap((key) => {
      if (typeof key !== "string" || key.length > 500) return [];
      const index = key.indexOf(":");
      return identifierKeys(key.slice(0, index), key.slice(index + 1));
    }))];
    if (!keys.length) throw new Error("A candidate is missing its listing ID.");
    const searches = Array.isArray(item.searches)
      ? item.searches.filter((query) => typeof query === "string").slice(0, 250).map((query) => query.slice(0, 250))
      : [];
    return { keys, name: typeof item.name === "string" ? item.name.slice(0, 500) : "", searches };
  });
}
