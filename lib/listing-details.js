export const detailHeaders = [
  "category", "type", "city", "country", "address", "full_address", "phone", "website", "site",
  "rating", "reviews", "business_status", "location_link",
];

function text(value) {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function metric(value, valid) {
  const source = text(value).replace(/,/g, "");
  const amount = Number(source);
  return source && Number.isFinite(amount) && valid(amount) ? amount : null;
}

export function listingDetails(row) {
  const country = text(row.country);
  const code = text(row.country_code).toLowerCase();
  const queryCountry = text(row.query || row.search_queries).split(",").at(-1).trim().toLowerCase();
  let countryFilter = country.toLowerCase();
  if (!countryFilter) {
    if (code === "ke" || code === "zw") countryFilter = code === "ke" ? "kenya" : "zimbabwe";
    else if (!code && ["kenya", "zimbabwe"].includes(queryCountry)) countryFilter = queryCountry;
  }
  const entries = {
    category: text(row.category),
    type: text(row.type),
    city: text(row.city),
    country,
    countryFilter,
    address: text(row.address) || text(row.full_address),
    phone: text(row.phone),
    website: text(row.website) || text(row.site),
    rating: metric(row.rating, (amount) => amount >= 0 && amount <= 5),
    reviews: metric(row.reviews, (amount) => Number.isSafeInteger(amount) && amount >= 0),
    businessStatus: text(row.business_status),
    mapsUrl: text(row.location_link),
  };
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== "" && value !== null));
}
