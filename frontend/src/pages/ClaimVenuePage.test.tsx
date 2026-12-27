import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("leaflet", () => ({
  default: {
    map: vi.fn(() => ({ on: vi.fn(), remove: vi.fn() })),
    tileLayer: vi.fn(() => ({ addTo: vi.fn() })),
    divIcon: vi.fn((opts) => ({ options: opts })),
    marker: vi.fn(() => ({ addTo: vi.fn().mockReturnThis(), on: vi.fn(), setLatLng: vi.fn() })),
  },
}));

import { ClaimVenuePage } from "./ClaimVenuePage";
import { useAuthStore } from "../stores/auth";
import { useLocationStore } from "../stores/location";
import type { DiscoveryPlace } from "../types/api";

const netraKendra: DiscoveryPlace = {
  osm_element_type: "node",
  osm_raw_id: "99887766",
  osm_id: "node/99887766",
  venue_tier: "DISCOVERY_ONLY",
  source: "openstreetmap",
  name: "Netra Kendra",
  type: "HEALTHCARE",
  subcategory: "Eye care centres",
  address: "MG Road, Sanjay Place, Agra",
  city: "agra",
  state: "Uttar Pradesh",
  postal_code: "282002",
  locality: "Sanjay Place",
  latitude: 27.199123,
  longitude: 78.006456,
  straight_line_distance_m: 2400,
  opening_hours: "Mo-Sa 09:00-18:00",
  website: null,
  phone: "+91-562-2521111",
  operator: null,
};

describe("ClaimVenuePage metadata prefill and coordinate correctness", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    useAuthStore.setState({
      user: { id: "u-1", full_name: "Rep User", email: "customer@demo.queueless.dev", phone: "+91-9999999999", memberships: [] },
      accessToken: "tok",
      initialized: true,
      pendingQueueId: null,
    });
    // Set customer's own location far away from Netra Kendra to verify it is NEVER copied!
    useLocationStore.setState({
      location: {
        lat: 27.111111,
        lng: 77.911111,
        label: "Customer Home",
        source: "detected",
        confirmedAt: new Date().toISOString(),
      },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ items: [] }), { status: 200 }))
    );
  });

  it("prefills Netra Kendra metadata, normalizes city, leaves official email blank, and uses establishment coordinates", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[{ pathname: "/claim-venue", state: { place: netraKendra } }]}>
          <Routes>
            <Route path="/claim-venue" element={<ClaimVenuePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByDisplayValue("Netra Kendra")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Eye care centres")).toBeInTheDocument();
    expect(screen.getByDisplayValue("MG Road, Sanjay Place, Agra")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Agra")).toBeInTheDocument();
    expect(screen.getByDisplayValue("282002")).toBeInTheDocument();
    expect(screen.getByText(/27\.199123, 78\.006456/)).toBeInTheDocument();
    expect(screen.queryByText(/27\.111111/)).not.toBeInTheDocument();
    expect(screen.getByText(/OSM node\/99887766/)).toBeInTheDocument();
    expect(screen.getByText(/Unavailable in OpenStreetMap/)).toBeInTheDocument();
    // Official email must NOT be prefilled with customer's personal/demo email
    const emailInput = screen.getByLabelText(/Official organization email/i) as HTMLInputElement;
    expect(emailInput.value).toBe("");
  });
});
