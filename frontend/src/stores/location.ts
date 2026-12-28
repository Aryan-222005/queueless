import { create } from "zustand";

export type LocationSource = "detected" | "manual" | "saved";

export interface SelectedLocation {
  lat: number;
  lng: number;
  label: string;
  city?: string | null;
  accuracyM?: number | null;
  source: LocationSource;
  confirmedAt: string;
}

const STORAGE_KEY = "queueless_saved_location_v2";

function loadSavedLocation(): SelectedLocation | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (typeof parsed?.lat !== "number" || typeof parsed?.lng !== "number" || typeof parsed?.label !== "string") {
      return null;
    }
    return {
      lat: parsed.lat,
      lng: parsed.lng,
      label: parsed.label,
      city: parsed.city ?? null,
      accuracyM: parsed.accuracyM ?? null,
      source: "saved",
      confirmedAt: parsed.confirmedAt || new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

interface LocationState {
  /** Never silently defaults to a city centre. Null until user detects, selects, or explicitly saves a location. */
  location: SelectedLocation | null;
  /** Incremented whenever the user refreshes or confirms location to bust query caches. */
  revision: number;
  demoMode: boolean;
  travelMode: "driving" | "walking" | "cycling";
  pickerOpen: boolean;
  confirmLocation: (loc: Omit<SelectedLocation, "confirmedAt">, persist?: boolean) => void;
  clearLocation: () => void;
  setDemoMode: (on: boolean) => void;
  setTravelMode: (mode: "driving" | "walking" | "cycling") => void;
  setPickerOpen: (open: boolean) => void;
}

export const useLocationStore = create<LocationState>((set) => ({
  location: typeof window !== "undefined" ? loadSavedLocation() : null,
  revision: 0,
  demoMode: false,
  travelMode: "driving",
  pickerOpen: false,
  confirmLocation: (loc, persist = false) => {
    const confirmed: SelectedLocation = { ...loc, confirmedAt: new Date().toISOString() };
    try {
      if (persist) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(confirmed));
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
    set((s) => ({ location: confirmed, revision: s.revision + 1 }));
  },
  clearLocation: () => {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    set((s) => ({ location: null, revision: s.revision + 1 }));
  },
  setDemoMode: (demoMode) => set({ demoMode }),
  setTravelMode: (travelMode) => set({ travelMode }),
  setPickerOpen: (pickerOpen) => set({ pickerOpen }),
}));
