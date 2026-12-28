import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const circleSpy = vi.fn(() => ({
  addTo: vi.fn().mockReturnThis(),
  getBounds: vi.fn(() => ({})),
  remove: vi.fn(),
}));
const markerSpy = vi.fn(() => ({
  addTo: vi.fn().mockReturnThis(),
  on: vi.fn(),
  setLatLng: vi.fn(),
  getLatLng: vi.fn(() => ({ lat: 27.21567, lng: 78.02123 })),
}));

vi.mock("leaflet", () => ({
  default: {
    map: vi.fn(() => ({
      on: vi.fn(),
      remove: vi.fn(),
      fitBounds: vi.fn(),
      setView: vi.fn(),
      getZoom: vi.fn(() => 15),
    })),
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    marker: (...args: any[]) => (markerSpy as any)(...args),
    circle: (...args: any[]) => (circleSpy as any)(...args),
  },
}));

import { LocationPickerModal, LocationPill } from "./LocationSelector";
import { useLocationStore } from "../stores/location";

describe("LocationSelector geolocation accuracy & confirmation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    useLocationStore.setState({ location: null, revision: 0, pickerOpen: false });
  });

  it("never silently defaults to a city centre and requests fresh high-accuracy GPS", async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback, _err, opts) => {
      expect(opts).toEqual({ enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 });
      success({
        coords: {
          latitude: 27.21567,
          longitude: 78.02123,
          accuracy: 500,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });

    Object.defineProperty(navigator, "geolocation", {
      value: { getCurrentPosition },
      configurable: true,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/places/reverse")) {
          expect(url).toContain("fresh=true");
          return new Response(
            JSON.stringify({ available: true, label: "Kamla Nagar, Agra", city: "Agra", latitude: 27.21567, longitude: 78.02123 }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ available: true, items: [] }), { status: 200 });
      })
    );

    render(
      <>
        <LocationPill />
        <LocationPickerModal />
      </>
    );

    // Initially no silent city centre default
    expect(screen.getByText("Set location")).toBeInTheDocument();
    expect(useLocationStore.getState().location).toBeNull();

    // Open modal & detect GPS
    fireEvent.click(screen.getByRole("button", { name: /Change location/i }));
    fireEvent.click(screen.getByRole("button", { name: /Detect my current location/i }));

    await waitFor(() => {
      expect(screen.getByText("Kamla Nagar, Agra")).toBeInTheDocument();
      expect(screen.getByText(/Accuracy ±500 m/i)).toBeInTheDocument();
    });

    // Not committed until user clicks Confirm Location
    expect(useLocationStore.getState().location).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Confirm Location/i }));

    await waitFor(() => {
      const confirmed = useLocationStore.getState().location;
      expect(confirmed).not.toBeNull();
      expect(confirmed?.lat).toBeCloseTo(27.21567, 4);
      expect(confirmed?.lng).toBeCloseTo(78.02123, 4);
      expect(confirmed?.source).toBe("detected");
      expect(confirmed?.accuracyM).toBe(500);
    });
  });
});
