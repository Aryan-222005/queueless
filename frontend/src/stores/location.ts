import { create } from "zustand";

export interface SelectedLocation {
  lat: number;
  lng: number;
  label: string;
  city?: string | null;
  accuracyM?: number | null;
  source: "gps" | "manual" | "preset";
}

export const LOCATION_PRESETS: SelectedLocation[] = [
  { lat: 27.1767, lng: 78.0081, label: "Agra, Uttar Pradesh", city: "Agra", source: "preset" },
  { lat: 27.4924, lng: 77.6737, label: "Mathura, Uttar Pradesh", city: "Mathura", source: "preset" },
  { lat: 12.9716, lng: 77.5946, label: "Bengaluru, Karnataka", city: "Bengaluru", source: "preset" },
];

interface LocationState {
  /** Session-only location (never persisted as continuous history). */
  location: SelectedLocation;
  demoMode: boolean;
  travelMode: "driving" | "walking" | "cycling";
  pickerOpen: boolean;
  setLocation: (loc: SelectedLocation) => void;
  setDemoMode: (on: boolean) => void;
  setTravelMode: (mode: "driving" | "walking" | "cycling") => void;
  setPickerOpen: (open: boolean) => void;
}

export const useLocationStore = create<LocationState>((set) => ({
  location: LOCATION_PRESETS[0], // Defaults to Agra for initial discovery; user can detect GPS or change anytime
  demoMode: false,
  travelMode: "driving",
  pickerOpen: false,
  setLocation: (location) => set({ location }),
  setDemoMode: (demoMode) => set({ demoMode }),
  setTravelMode: (travelMode) => set({ travelMode }),
  setPickerOpen: (pickerOpen) => set({ pickerOpen }),
}));
