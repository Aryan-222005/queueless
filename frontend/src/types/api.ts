export interface Membership {
  organization_id: string;
  organization_name: string;
  organization_type: string;
  role: "ADMIN" | "STAFF";
}

export interface User {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  is_superadmin?: boolean;
  memberships: Membership[];
}

export interface IndustryConfig {
  label: string;
  short: string;
  icon: string;
  customer: string;
  provider: string;
  department: string;
  counter: string;
  service_fields: string[];
  notice: string | null;
  priority_categories: string[];
}

export interface MetaResponse {
  industries: Record<string, IndustryConfig>;
  routing: {
    provider: string;
    profiles: ("driving" | "walking" | "cycling")[];
    is_simulated: boolean;
    traffic_aware: boolean;
  };
}

export interface QueueSummary {
  queue_id: string;
  status: "OPEN" | "PAUSED" | "CLOSED";
  waiting: number;
  now_serving: string[];
  open_counters: number;
  estimated_wait_minutes: number | null;
  estimate_unavailable_reason: string | null;
  estimate_basis: string;
  avg_service_minutes: number;
  active_tokens?: number;
  maximum_capacity?: number;
  capacity_remaining: number;
  daily_issued?: number;
  daily_limit?: number | null;
  auto_reopen_enabled?: boolean;
  reopen_threshold?: number;
  booking_available?: boolean;
  booking_pause_reason?: "capacity_reached" | "daily_limit" | "manual_pause" | "manual_close" | "queue_closed" | null;
  remaining_to_reopen?: number;
  check_in_buffer: number;
}

export interface ServiceItem {
  service_id: string;
  name: string;
  code: string;
  description: string | null;
  config: Record<string, string>;
  department: string;
  department_id: string;
  location_note: string | null;
  hours: Record<string, [string, string]>;
  queue_id: string;
  summary: QueueSummary;
  open_now: boolean;
}

export type VenueTier = "PARTICIPATING" | "DISCOVERY_ONLY" | "DEMO";

export interface OrganizationItem {
  id: string;
  name: string;
  slug: string;
  type: string;
  venue_tier?: VenueTier;
  verification_status?: string;
  description: string | null;
  address: string;
  locality: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string;
  is_demo: boolean;
  contact_phone: string | null;
  website?: string | null;
  osm_id?: string | null;
  services: ServiceItem[];
  straight_line_distance_m: number | null;
  open_now: boolean;
}

export interface DiscoveryPlace {
  osm_element_type: "node" | "way" | "relation";
  osm_raw_id: string;
  osm_id: string;
  venue_tier: "DISCOVERY_ONLY";
  source: "openstreetmap";
  name: string;
  official_name?: string | null;
  type: string;
  subcategory: string | null;
  address: string | null;
  city: string | null;
  district?: string | null;
  state: string | null;
  postal_code: string | null;
  country?: string | null;
  locality: string | null;
  latitude: number;
  longitude: number;
  straight_line_distance_m: number;
  opening_hours: string | null;
  website: string | null;
  phone: string | null;
  email?: string | null;
  wikidata?: string | null;
  operator: string | null;
}

export interface TokenView {
  id: string;
  token_number: string;
  status: "WAITING" | "CALLED" | "CHECKED_IN" | "SERVING" | "COMPLETED" | "CANCELLED" | "NO_SHOW" | "EXPIRED";
  active: boolean;
  service_date: string;
  created_at: string;
  called_at: string | null;
  completed_at: string | null;
  priority_category: string | null;
  people_ahead: number;
  estimated_wait_minutes: number | null;
  estimate_unavailable_reason: string | null;
  estimate_basis: string | null;
  open_counters: number | null;
  now_serving: string[];
  counter: string | null;
  grace_deadline: string | null;
  late_request: { status: string; minutes: number } | null;
  queue: {
    id: string;
    name: string;
    status: "OPEN" | "PAUSED" | "CLOSED";
    check_in_buffer: number;
    no_show_grace_period: number;
    requires_check_in: boolean;
  };
  service: {
    id: string;
    name: string;
    config: Record<string, string>;
  };
  department: {
    name: string;
    location_note: string | null;
  };
  organization: {
    id: string;
    name: string;
    type: string;
    address: string;
    timezone: string;
    is_demo?: boolean;
    venue_tier?: VenueTier;
    contact_phone: string | null;
    late_policy: { allow_extension_requests?: boolean; max_extension_minutes?: number };
  };
  destination: { latitude: number; longitude: number } | null;
  server_time: string;
}

export interface RouteEstimate {
  available: boolean;
  reason?: string;
  cached?: boolean;
  straight_line_distance_m?: number;
  provider?: string;
  profile?: string;
  distance_m?: number;
  duration_s?: number;
  geometry?: [number, number][];
  is_simulated?: boolean;
  traffic_aware?: boolean;
  computed_at?: string;
}

export interface ShortcutItem {
  service_id: string;
  name: string;
  department: string;
  organization: string;
  organization_type: string;
  queue_id: string;
  timezone: string;
  last_used?: string;
}

export interface NotificationItem {
  id: string;
  type: string;
  title: string;
  message: string;
  link: string | null;
  read: boolean;
  created_at: string;
}
