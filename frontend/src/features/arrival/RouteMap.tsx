import { useEffect, useRef } from "react";
import L from "leaflet";
import { Crosshair } from "lucide-react";

interface Props {
  destination: { latitude: number; longitude: number };
  destinationLabel: string;
  origin: { lat: number; lng: number } | null;
  geometry: [number, number][] | null;
  isSimulated?: boolean;
  onSelectOrigin: (lat: number, lng: number) => void;
}

function pinIcon(color: string, label: string) {
  return L.divIcon({
    className: "",
    html: `<div style="display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:9999px;background:${color};color:#fff;font-size:11px;font-weight:700;border:2px solid #fff;box-shadow:0 2px 6px rgba(15,23,42,0.35)">${label}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

export default function RouteMap({ destination, destinationLabel, origin, geometry, isSimulated, onSelectOrigin }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelectOrigin);
  onSelectRef.current = onSelectOrigin;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [destination.latitude, destination.longitude],
      zoom: 14,
      zoomControl: true,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(map);
    const group = L.layerGroup().addTo(map);
    map.on("click", (e: L.LeafletMouseEvent) => {
      onSelectRef.current(Number(e.latlng.lat.toFixed(5)), Number(e.latlng.lng.toFixed(5)));
    });
    mapRef.current = map;
    layerRef.current = group;

    return () => {
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, [destination.latitude, destination.longitude]);

  const fitBounds = () => {
    const map = mapRef.current;
    if (!map) return;
    const pts: [number, number][] = [[destination.latitude, destination.longitude]];
    if (origin) pts.push([origin.lat, origin.lng]);
    if (geometry && geometry.length > 1) {
      pts.push(...geometry);
    }
    if (pts.length === 1) {
      map.setView(pts[0], 15);
    } else {
      map.fitBounds(L.latLngBounds(pts), { padding: [36, 36], maxZoom: 16 });
    }
  };

  useEffect(() => {
    const group = layerRef.current;
    if (!group) return;
    group.clearLayers();

    L.marker([destination.latitude, destination.longitude], { icon: pinIcon("#0F172A", "D") })
      .bindPopup(destinationLabel)
      .addTo(group);

    if (origin) {
      L.marker([origin.lat, origin.lng], { icon: pinIcon("#0D9488", "U") })
        .bindPopup("Your starting point")
        .addTo(group);
    }

    if (geometry && geometry.length > 1) {
      L.polyline(geometry, {
        color: isSimulated ? "#64748B" : "#0D9488",
        weight: 4,
        opacity: 0.85,
        dashArray: isSimulated ? "6 8" : undefined,
      }).addTo(group);
    }
    fitBounds();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destination.latitude, destination.longitude, destinationLabel, origin?.lat, origin?.lng, geometry, isSimulated]);

  return (
    <div className="relative">
      <div
        ref={containerRef}
        className="h-64 sm:h-72 w-full rounded-lg border border-slate-200 bg-slate-100"
        aria-label="Route map. Click anywhere on the map to set a manual starting point."
      />
      <button
        type="button"
        onClick={fitBounds}
        aria-label="Recenter map"
        className="absolute right-2.5 top-2.5 z-[400] inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm hover:bg-slate-50"
      >
        <Crosshair className="h-3.5 w-3.5" /> Recenter
      </button>
    </div>
  );
}
