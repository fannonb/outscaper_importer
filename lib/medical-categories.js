export const medicalCategories = [
  "Doctor", "Medical clinic", "Dentist", "Pharmacy", "Radiologist", "Medical laboratory", "Laboratory",
];

const normalize = (value) => value.trim().toLowerCase();
const supported = new Set(medicalCategories.map(normalize));

export function requestedMedicalCategories(queries) {
  const categories = queries.map((query) => normalize(query.split(",")[0]));
  return categories.every((category) => supported.has(category)) ? new Set(categories) : null;
}

export function matchesMedicalCategory(record, categories) {
  const labels = [record.category, record.type, record.subtypes].flat()
    .filter((value) => typeof value === "string")
    .flatMap((value) => value.split(",").map(normalize));
  return labels.some((label) => categories.has(label));
}
