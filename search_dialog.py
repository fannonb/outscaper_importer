"""Build Google Places searches from selected healthcare categories and locations."""

from dataclasses import dataclass
import tkinter as tk
from tkinter import simpledialog, ttk


HEALTH_CATEGORIES = (
    "Medical clinics", "Hospitals", "Dental clinics", "Diagnostic laboratories",
    "Pharmacies", "Physiotherapy clinics", "Eye clinics", "Maternity clinics",
    "Mental health clinics", "Specialist medical practices",
)

CITY_PRESETS = {
    "Kenya": ("Nairobi", "Mombasa", "Kisumu", "Nakuru", "Eldoret", "Thika"),
    "Zimbabwe": ("Harare", "Bulawayo", "Mutare", "Gweru", "Kwekwe", "Chitungwiza"),
}


@dataclass(frozen=True)
class SearchSelection:
    categories: tuple[str, ...] = ()
    locations: tuple[tuple[str, str], ...] = ()

    @property
    def queries(self):
        return [
            f"{category} in {city}, {country}"
            for country, city in self.locations for category in self.categories
        ]


class SearchDialog(simpledialog.Dialog):
    def __init__(self, parent, selection):
        self.selection = selection
        self.locations = list(selection.locations)
        super().__init__(parent, title="Search by category and location")

    def body(self, master):
        self.configure(background="white")
        master.configure(background="white")
        frame = ttk.Frame(master, style="Card.TFrame", padding=(12, 8))
        frame.pack(fill="both", expand=True)

        categories = ttk.Frame(frame, style="Card.TFrame")
        categories.grid(row=0, column=0, sticky="nsew", padx=(0, 25))
        ttk.Label(categories, text="Healthcare categories", style="Section.TLabel").grid(
            row=0, column=0, columnspan=2, sticky="w", pady=(0, 8),
        )
        self.category_values = {}
        for index, name in enumerate(HEALTH_CATEGORIES):
            selected = tk.BooleanVar(self, value=name in self.selection.categories)
            self.category_values[name] = selected
            ttk.Checkbutton(categories, text=name, variable=selected, command=self.update_count,
                            style="Card.TCheckbutton").grid(
                row=1 + index // 2, column=index % 2, sticky="w", padx=(0, 10), pady=4,
            )
        ttk.Label(categories, text="Other categories", style="Card.TLabel").grid(
            row=6, column=0, columnspan=2, sticky="w", pady=(12, 4),
        )
        self.custom_value = tk.StringVar(self, value="; ".join(
            item for item in self.selection.categories if item not in HEALTH_CATEGORIES
        ))
        ttk.Entry(categories, textvariable=self.custom_value, width=34).grid(
            row=7, column=0, columnspan=2, sticky="ew",
        )
        ttk.Label(categories, text="Use semicolons between additional categories.",
                  style="CardHint.TLabel").grid(row=8, column=0, columnspan=2, sticky="w", pady=(4, 0))

        places = ttk.Frame(frame, style="Card.TFrame")
        places.grid(row=0, column=1, sticky="nsew")
        ttk.Label(places, text="Locations", style="Section.TLabel").grid(
            row=0, column=0, columnspan=2, sticky="w", pady=(0, 8),
        )
        self.country = tk.StringVar(self, value="Kenya")
        self.city = tk.StringVar(self, value=CITY_PRESETS["Kenya"][0])
        ttk.Label(places, text="Country", style="Card.TLabel").grid(row=1, column=0, sticky="w")
        ttk.Label(places, text="City or neighborhood", style="Card.TLabel").grid(row=1, column=1, sticky="w")
        country_input = ttk.Combobox(places, textvariable=self.country, values=tuple(CITY_PRESETS), width=15)
        country_input.grid(row=2, column=0, sticky="ew", padx=(0, 8), pady=(4, 8))
        self.city_input = ttk.Combobox(places, textvariable=self.city, values=CITY_PRESETS["Kenya"], width=21)
        self.city_input.grid(row=2, column=1, sticky="ew", pady=(4, 8))
        ttk.Button(places, text="Add location", command=self.add_location).grid(
            row=3, column=0, columnspan=2, sticky="ew",
        )
        self.location_list = tk.Listbox(
            places, height=5, selectmode="extended", exportselection=False,
            font=("Segoe UI", 10), foreground="#172341", background="white",
            selectbackground="#2449AD", selectforeground="white", relief="solid", borderwidth=1,
        )
        self.location_list.grid(row=4, column=0, columnspan=2, sticky="ew", pady=(10, 6))
        location_scroll = ttk.Scrollbar(places, orient="vertical", command=self.location_list.yview)
        location_scroll.grid(row=4, column=2, sticky="ns", pady=(10, 6))
        self.location_list.configure(yscrollcommand=location_scroll.set)
        self.remove_button = ttk.Button(places, text="Remove selected", command=self.remove_locations)
        self.remove_button.grid(row=5, column=0, columnspan=2, sticky="e")
        self.location_list.bind("<<ListboxSelect>>", lambda _: self.update_remove_button())
        self.country.trace_add("write", self.change_country)
        self.custom_value.trace_add("write", self.update_count)
        self.rebuild_locations()
        return country_input

    def buttonbox(self):
        bar = ttk.Frame(self, style="Card.TFrame", padding=(17, 8, 17, 16))
        bar.pack(fill="x")
        self.summary = tk.StringVar(self)
        ttk.Label(bar, textvariable=self.summary, style="CardHint.TLabel", wraplength=340).pack(side="left")
        self.submit_button = ttk.Button(bar, text="Find listing IDs", style="Primary.TButton", command=self.ok)
        self.submit_button.pack(side="right")
        ttk.Button(bar, text="Cancel", command=self.cancel).pack(side="right", padx=(0, 8))
        self.bind("<Escape>", self.cancel)
        self.update_count()

    def change_country(self, *_):
        preset = next((name for name in CITY_PRESETS if name.casefold() == self.country.get().strip().casefold()), "")
        choices = CITY_PRESETS.get(preset, ())
        self.city_input.configure(values=choices)
        self.city.set(choices[0] if choices else "")

    def add_location(self):
        country, city = (value.get().strip() for value in (self.country, self.city))
        if not country or not city:
            self.summary.set("Enter a country and city, then add the location.")
            return
        keys = {(saved_country.casefold(), saved_city.casefold()) for saved_country, saved_city in self.locations}
        if (country.casefold(), city.casefold()) in keys:
            self.summary.set(f"{city}, {country} is already selected.")
            return
        self.locations.append((country, city))
        self.rebuild_locations()
        self.location_list.see(tk.END)
        self.update_count()

    def remove_locations(self):
        selected = set(self.location_list.curselection())
        self.locations = [location for index, location in enumerate(self.locations) if index not in selected]
        self.rebuild_locations()
        self.update_count()

    def rebuild_locations(self):
        self.location_list.delete(0, tk.END)
        for country, city in self.locations:
            self.location_list.insert(tk.END, f"{city}, {country}")
        self.update_remove_button()

    def update_remove_button(self):
        self.remove_button.configure(state="normal" if self.location_list.curselection() else "disabled")

    def search_selection(self):
        chosen = {name.casefold(): name for name, selected in self.category_values.items() if selected.get()}
        for label in self.custom_value.get().split(";"):
            label = label.strip()
            if label:
                chosen.setdefault(label.casefold(), label)
        return SearchSelection(tuple(chosen.values()), tuple(self.locations))

    def update_count(self, *_):
        selection = self.search_selection()
        total = len(selection.categories) * len(selection.locations)
        label = "Google Places search" if total == 1 else "Google Places searches"
        self.summary.set(f"{total:,} {label} planned" if total else "Select categories and add a location.")
        self.submit_button.configure(state="normal" if total else "disabled")

    def validate(self):
        return bool(self.search_selection().queries)

    def apply(self):
        self.result = self.search_selection()
