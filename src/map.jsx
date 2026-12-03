// The map view of search results, and the pin staff drag to correct a listing's position. MapLibre is a
// large library, so this file is only loaded when a map is actually opened.
import React, { useEffect, useRef, useState } from "react";
import { Map as MapLibre, Marker, NavigationControl, Popup, LngLatBounds, getVersion, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { AVAILABILITY, money } from "../shared/catalog.js";
import { api, daysAgo } from "./api.js";
import { UpgradePrompt, go } from "./ui.jsx";

// Served unchanged by the Vite config (see vite.config.js); the version stops browsers using an old copy.
setWorkerUrl(`/maplibre-gl-worker.mjs?v=${getVersion()}`);
// Map tiles: VITE_MAP_STYLE_URL (e.g. a MapTiler style with a domain-restricted key), otherwise
// OpenFreeMap, which needs no key.
const STYLE = import.meta.env.VITE_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/liberty";
const HOUSTON = [-95.3698, 29.7604];
const PIN = { available: "#168c89", coming_soon: "#3f8fb0" };

// A compact listing card inside the map popup, built from data (never from HTML strings).
function popupCard(p) {
  const el = document.createElement("div");
  el.className = "map-card";
  const a = document.createElement("a");
  a.href = `/apartments/${encodeURIComponent(p.id)}`;
  a.addEventListener("click", (e) => { e.preventDefault(); go(a.getAttribute("href")); });
  if (p.photo) { const img = document.createElement("img"); img.src = p.photo; img.alt = ""; a.append(img); }
  const name = document.createElement("strong"); name.textContent = p.name; a.append(name);
  el.append(a);
  const line = document.createElement("span");
  line.textContent = [p.neighborhood, p.rentFrom != null ? `from ${money(p.rentFrom)}/mo` : "Price not provided"].filter(Boolean).join(" · ");
  el.append(line);
  const avail = document.createElement("span");
  avail.className = `map-avail${p.stale ? " is-stale" : ""}`;
  avail.textContent = `${AVAILABILITY[p.availability] || "Availability not confirmed"}${p.checkedAt ? ` · checked ${daysAgo(p.checkedAt)}` : ""}`;
  el.append(avail);
  return el;
}

export default function ResultsMap({ search, onList }) {
  const box = useRef(null);
  const map = useRef(null);
  const [state, setState] = useState({ status: "loading" });
  const [trouble, setTrouble] = useState(""); // "start": the map couldn't be created; "background": its tiles didn't load

  // One map for the life of the view; its pins are replaced when the search changes.
  useEffect(() => {
    let m;
    // Browsers without WebGL (or with graphics acceleration switched off) can't create a map at all.
    try { m = new MapLibre({ container: box.current, style: STYLE, center: HOUSTON, zoom: 10, attributionControl: { compact: true } }); }
    catch (e) { console.warn("[map]", e?.message || e); setTrouble("start"); return undefined; }
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    // Until the map's style has arrived there is nothing to put pins on, so a failure before then is
    // worth telling the visitor about. Later errors (one missing tile, say) are left alone.
    m.on("error", (e) => { if (!map.current) { console.warn("[map]", e?.error?.message || e); setTrouble("background"); } });
    if (import.meta.env.DEV) window.__resultsMap = m; // for debugging in the browser console
    // "style.load" rather than "load": "load" waits for every basemap tile, so one slow tile server would
    // keep the pins off the map. The pins only need the style itself.
    m.on("style.load", () => {
      if (m.getSource("listings")) return;
      m.addSource("listings", { type: "geojson", data: { type: "FeatureCollection", features: [] }, cluster: true, clusterRadius: 44, clusterMaxZoom: 14 });
      m.addLayer({ id: "clusters", type: "circle", source: "listings", filter: ["has", "point_count"],
        paint: { "circle-color": "#0d2943", "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 50, 26], "circle-stroke-width": 3, "circle-stroke-color": "#ffffff" } });
      m.addLayer({ id: "cluster-count", type: "symbol", source: "listings", filter: ["has", "point_count"],
        layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 13, "text-font": ["Noto Sans Bold"] }, paint: { "text-color": "#ffffff" } });
      m.addLayer({ id: "points", type: "circle", source: "listings", filter: ["!", ["has", "point_count"]],
        paint: { "circle-color": ["match", ["get", "availability"], "available", PIN.available, "coming_soon", PIN.coming_soon, "#7b8a90"], "circle-radius": 9, "circle-stroke-width": 3, "circle-stroke-color": "#ffffff" } });
      m.on("click", "clusters", async (e) => {
        const f = e.features[0];
        const zoom = await m.getSource("listings").getClusterExpansionZoom(f.properties.cluster_id);
        m.easeTo({ center: f.geometry.coordinates, zoom });
      });
      m.on("click", "points", (e) => {
        const p = JSON.parse(e.features[0].properties.data);
        new Popup({ offset: 14, maxWidth: "260px" }).setLngLat(e.features[0].geometry.coordinates).setDOMContent(popupCard(p)).addTo(m);
      });
      for (const layer of ["clusters", "points"]) {
        m.on("mouseenter", layer, () => { m.getCanvas().style.cursor = "pointer"; });
        m.on("mouseleave", layer, () => { m.getCanvas().style.cursor = ""; });
      }
      map.current = m;
      setTrouble("");
      setState((s) => ({ ...s, ready: true }));
    });
    return () => { map.current = null; m.remove(); };
  }, []);

  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, status: "loading" }));
    api.properties({ ...Object.fromEntries(new URLSearchParams(search)), view: "map" })
      .then((r) => live && setState((s) => ({ ...s, status: "ready", data: r })))
      .catch((e) => live && setState((s) => ({ ...s, status: "error", error: e })));
    return () => { live = false; };
  }, [search]);

  // Puts the pins on the map once both the map and the results are ready, and fits the view to them.
  useEffect(() => {
    const m = map.current;
    if (!m || !state.ready || state.status !== "ready") return;
    const pts = state.data.points;
    m.getSource("listings").setData({
      type: "FeatureCollection",
      features: pts.map((p) => ({ type: "Feature", geometry: { type: "Point", coordinates: [p.lng, p.lat] }, properties: { availability: p.availability, data: JSON.stringify(p) } })),
    });
    if (pts.length === 1) m.easeTo({ center: [pts[0].lng, pts[0].lat], zoom: 14 });
    else if (pts.length > 1) {
      const b = new LngLatBounds();
      for (const p of pts) b.extend([p.lng, p.lat]);
      m.fitBounds(b, { padding: 56, maxZoom: 14, duration: 400 });
    }
  }, [state.ready, state.status, state.data]);

  const d = state.data;
  return (
    <div className="results-map">
      {state.status === "error" && (state.error.code === "upgrade_required" ? <UpgradePrompt error={state.error} />
        : state.error.status === 401 ? <p className="form-error" role="alert">{state.error.message} <a href={`/signin?next=${encodeURIComponent(`/apartments${search}`)}`}>Sign in</a></p>
        : <p className="form-error" role="alert">{state.error.message}</p>)}
      {trouble && (
        <p className="form-error" role="alert">
          {trouble === "start" ? "This browser couldn’t draw the map." : "The map’s background is taking a long time to load, or couldn’t be loaded."} The list has the same apartments.
          {onList && <> <button type="button" className="link-button" onClick={onList}>Show the list</button></>}
        </p>
      )}
      <div className="map-box" ref={box} role="region" aria-label="Map of matching apartments. The list view shows the same results." hidden={trouble === "start"} />
      {d && (
        <p className="map-note" role="status">
          {d.points.length} of {d.total} apartment{d.total === 1 ? "" : "s"} shown on the map.
          {d.missing > 0 && ` ${d.missing} ${d.missing === 1 ? "has" : "have"} no map location yet and ${d.missing === 1 ? "isn’t" : "aren’t"} shown; switch to the list to see ${d.missing === 1 ? "it" : "them"}.`}
          {d.capped && " Only the first 500 are shown: narrow the search to see the rest."}
        </p>
      )}
      <p className="map-legend"><span style={{ background: PIN.available }} /> Available now <span style={{ background: PIN.coming_soon }} /> Coming soon <span style={{ background: "#7b8a90" }} /> Other or not confirmed</p>
    </div>
  );
}

// Staff: drag the pin to where the building really is, or go back to looking the address up.
export function LocationPicker({ propertyId, location, onChange }) {
  const box = useRef(null);
  const marker = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const start = location ? [location.lng, location.lat] : HOUSTON;
    let m;
    try { m = new MapLibre({ container: box.current, style: STYLE, center: start, zoom: location ? 15 : 10, attributionControl: { compact: true } }); }
    catch (e) { console.warn("[map]", e?.message || e); setError("This browser couldn’t draw the map, so the pin can’t be moved here. The address lookup still works."); return undefined; }
    m.addControl(new NavigationControl({ showCompass: false }), "top-right");
    const mk = new Marker({ draggable: true, color: "#0d2943" }).setLngLat(start).addTo(m);
    mk.on("dragend", async () => {
      const { lat, lng } = mk.getLngLat();
      setBusy(true); setError("");
      try { onChange((await api.admin.setLocation(propertyId, { lat, lng })).location); } catch (e) { setError(e.message); }
      finally { setBusy(false); }
    });
    marker.current = mk;
    return () => m.remove();
  }, [propertyId]); // eslint-disable-line react-hooks/exhaustive-deps
  const lookup = async () => {
    setBusy(true); setError("");
    try {
      const r = await api.admin.setLocation(propertyId, { clear: true });
      onChange(r.location);
      if (r.location) marker.current?.setLngLat([r.location.lng, r.location.lat]);
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  return (
    <div className="location-picker">
      <div className="map-box small" ref={box} aria-label="Drag the pin to the building's position" />
      <p className="muted small">
        {location ? (location.source === "manual" ? "Placed by hand. " : "Found from the address. ") : "Not on the map yet: drag the pin to the building. "}
        Drag the pin to correct it.{" "}
        <button type="button" className="link-button" onClick={lookup} disabled={busy}>Look it up from the address instead</button>
      </p>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
