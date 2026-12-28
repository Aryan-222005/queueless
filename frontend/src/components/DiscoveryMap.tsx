import { useEffect, useRef } from "react";
import L from "leaflet";
import type { DiscoveryPlace, OrganizationItem } from "../types/api";

interface Props {
  userLocation: { lat: number; lng: number; label: string; accuracyM?: number | null };
  organizations: OrganizationItem[];
  places: DiscoveryPlace[];
  routeGeometry?: [number, number][] | null;
}

function markerIcon(bg: string, text: string) {
  return L.divIcon({
    className: "",
    html: `<div style="display:flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:9999px;background:${bg};color:#fff;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 5px rgba(15,23,42,0.35)">${text}</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
  });
}

export default function DiscoveryMap({ userLocation, organizations, places, routeGeometry }: Props) {
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const groupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!elRef.current || mapRef.current) return;
    const map = L.map(elRef.current, { center: [userLocation.lat, userLocation.lng], zoom: 14 });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(map);
    groupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      groupRef.current = null;
    };
  }, [userLocation.lat, userLocation.lng]);

  useEffect(() => {
    const map = mapRef.current;
    const group = groupRef.current;
    if (!map || !group) return;
    group.clearLayers();

    const pts: [number, number][] = [[userLocation.lat, userLocation.lng]];
    if (userLocation.accuracyM && userLocation.accuracyM > 0) {
      L.circle([userLocation.lat, userLocation.lng], {
        radius: userLocation.accuracyM,
        color: "#0D9488",
        fillColor: "#14B8A6",
        fillOpacity: 0.12,
        weight: 1.5,
      }).addTo(group);
    }
    L.marker([userLocation.lat, userLocation.lng], { icon: markerIcon("#0F172A", "U") })
      .bindPopup(`<strong>Your confirmed location</strong><br/>${userLocation.label}`)
      .addTo(group);

    for (const o of organizations) {
      if (o.latitude == null || o.longitude == null) continue;
      pts.push([o.latitude, o.longitude]);
      const color = o.is_demo ? "#D97706" : "#0D9488";
      const tag = o.is_demo ? "Demo venue" : "Verified partner · Live booking";
      L.marker([o.latitude, o.longitude], { icon: markerIcon(color, o.is_demo ? "D" : "Q") })
        .bindPopup(`<strong>${o.name}</strong><br/><span style="font-size:11px;color:#475569">${tag}</span>`)
        .addTo(group);
    }

    for (const p of places.slice(0, 30)) {
      pts.push([p.latitude, p.longitude]);
      L.marker([p.latitude, p.longitude], { icon: markerIcon("#64748B", "•") })
        .bindPopup(
          `<strong>${p.name}</strong><br/><span style="font-size:11px;color:#475569">${p.type} · Discovery-only (OSM)</span>`
        )
        .addTo(group);
    }

    if (routeGeometry && routeGeometry.length > 1) {
      L.polyline(routeGeometry, { color: "#0D9488", weight: 4, opacity: 0.9 }).addTo(group);
      pts.push(...routeGeometry);
    }

    if (pts.length > 1) {
      map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 15 });
    } else {
      map.setView([userLocation.lat, userLocation.lng], 13);
    }
  }, [userLocation, organizations, places, routeGeometry]);

  return (
    <div className="space-y-2">
      <div
        ref={elRef}
        className="h-[420px] w-full rounded-xl border border-slate-200 bg-slate-100"
        aria-label="Map of nearby establishments"
      />
      <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 px-1">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full bg-navy-900 inline-block" /> Your location
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full bg-teal-600 inline-block" /> Participating partner (live booking)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-full bg-slate-500 inline-block" /> Discovery-only (OpenStreetMap)
        </span>
      </div>
    </div>
  );
}
