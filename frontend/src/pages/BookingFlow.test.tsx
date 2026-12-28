import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HomePage } from "./HomePage";
import { useAuthStore } from "../stores/auth";

const mockOrgs = {
  items: [
    {
      id: "org-1",
      name: "St. Jude Community Hospital",
      slug: "st-jude",
      type: "HOSPITAL",
      description: "Demo clinic",
      address: "42 MG Road",
      locality: "MG Road",
      latitude: 12.9756,
      longitude: 77.6066,
      timezone: "Asia/Kolkata",
      is_demo: true,
      contact_phone: "+91-80-4000-1100",
      straight_line_distance_m: null,
      open_now: true,
      services: [
        {
          service_id: "svc-1",
          name: "General Consultation",
          code: "OPD",
          description: null,
          config: { provider_name: "Dr. Ananya Rao" },
          department: "General OPD",
          department_id: "dept-1",
          location_note: "Ground Floor",
          hours: {},
          queue_id: "q-1",
          open_now: true,
          summary: {
            queue_id: "q-1",
            status: "OPEN",
            waiting: 3,
            now_serving: ["OPD-001"],
            open_counters: 2,
            estimated_wait_minutes: 15,
            estimate_unavailable_reason: null,
            estimate_basis: "default",
            avg_service_minutes: 10,
            capacity_remaining: 97,
            check_in_buffer: 5,
          },
        },
      ],
    },
  ],
};

describe("3-interaction booking flow on HomePage", () => {
  beforeEach(() => {
    useAuthStore.setState({
      user: { id: "u-1", full_name: "Aarav Sharma", email: "a@example.com", phone: null, memberships: [] },
      accessToken: "test-token",
      initialized: true,
      pendingQueueId: null,
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/tokens") && init?.method === "POST") {
          return new Response(JSON.stringify({ id: "tok-99", token_number: "OPD-004", status: "WAITING" }), {
            status: 201,
          });
        }
        if (url.includes("/organizations")) {
          return new Response(JSON.stringify(mockOrgs), { status: 200 });
        }
        if (url.includes("/meta")) {
          return new Response(JSON.stringify({ industries: { HOSPITAL: { short: "Hospitals", counter: "room", notice: "Not for emergencies." } }, routing: { profiles: ["driving"] } }), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [], favourites: [], recent: [] }), { status: 200 });
      })
    );
  });

  it("completes returning-user booking in 3 primary interactions", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/app"]}>
          <Routes>
            <Route path="/app" element={<HomePage />} />
            <Route path="/token/:tokenId" element={<div>ACTIVE_TOKEN_SCREEN</div>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Interaction 1: Select Healthcare category
    fireEvent.click(screen.getByRole("tab", { name: /Healthcare/i }));

    // Interaction 2: Select General Consultation service inline
    const svcBtn = await screen.findByText("General Consultation");
    fireEvent.click(svcBtn);

    // Interaction 3: Press Get Token
    const getTokenBtn = await screen.findByRole("button", { name: /^Get Token$/i });
    fireEvent.click(getTokenBtn);

    // Immediately transitions to Active Token screen
    await waitFor(() => {
      expect(screen.getByText("ACTIVE_TOKEN_SCREEN")).toBeInTheDocument();
    });
  });
});
