import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MlMap } from "maplibre-gl";
// bundle MapLibre's web worker (and its shared chunk) so production builds can load it
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import { REGION } from "./model/region";
import { arrivalTimes, cellFire, DEFAULT_CANOPY, type Weather } from "./model/spread";
import { equilibriumMoisture } from "./model/rothermel";
import { fetchLiveWeather, loadRegion, lonLatToCell, type LiveWeather, type RegionData } from "./data";

type Scenario = "live" | "1991" | "custom";
interface Wx { tempF: number; rh: number; windMph: number; windFromDeg: number; fireSeason: boolean }

/** Approximate conditions on the morning of Oct 20, 1991 from published accounts:
 *  hot (around 90°F), very dry (RH in the teens), northeast "Diablo" wind ~20-25 mi/h with stronger gusts. */
const WX_1991: Wx = { tempF: 90, rh: 16, windMph: 25, windFromDeg: 45, fireSeason: true };
const MAX_MIN = 360;
maplibregl.setWorkerUrl(workerUrl);
const { west, south, east, north } = REGION.bbox;
const CENTER: [number, number] = [-122.215, 37.866];
// near the origin of the 1991 Tunnel Fire, above Highway 24 / Caldecott Tunnel
const DEMO_IGNITION: [number, number] = [-122.2265, 37.8615];

const COLORS = {
  low: [255, 210, 63], mid: [255, 140, 26], high: [240, 60, 20], crown: [255, 40, 110], burned: [120, 34, 28],
} as const;

function moistureFor(wx: Wx) {
  const d1 = equilibriumMoisture(wx.tempF, wx.rh);
  return {
    d1, d10: d1 + 0.01, d100: d1 + 0.02,
    // live fuel moisture: cured / drought-stressed in fire season, green in the wet season
    liveHerb: wx.fireSeason ? 0.3 : 1.5,
    liveWoody: wx.fireSeason ? 0.6 : 1.2,
  };
}
const compass = (deg: number) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((deg % 360) + 360) % 360 / 45) % 8];
const fmtT = (m: number) => `${Math.floor(m / 60)}h ${String(Math.floor(m % 60)).padStart(2, "0")}m`;

export default function App() {
  const [data, setData] = useState<RegionData | null>(null);
  const [live, setLive] = useState<LiveWeather | null>(null);
  const [liveErr, setLiveErr] = useState(false);
  const [scenario, setScenario] = useState<Scenario>("1991");
  const [custom, setCustom] = useState<Wx>(WX_1991);
  const [canopyOn, setCanopyOn] = useState(true);
  const [ignition, setIgnition] = useState<[number, number] | null>(null);
  const [breakLines, setBreakLines] = useState<[number, number][][]>([]);
  const [mode, setMode] = useState<"ignite" | "break">("ignite");
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [showHow, setShowHow] = useState(false);
  const [mapReady, setMapReady] = useState(false);

  const mapRef = useRef<MlMap | null>(null);
  const mapDiv = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(document.createElement("canvas"));
  const modeRef = useRef(mode); modeRef.current = mode;

  useEffect(() => { loadRegion().then(setData); }, []);
  useEffect(() => {
    fetchLiveWeather(CENTER[1], CENTER[0]).then(setLive).catch(() => setLiveErr(true));
  }, []);

  const wx: Wx = scenario === "1991" ? WX_1991
    : scenario === "live" && live
      ? { tempF: live.tempF, rh: live.rh, windMph: live.windMph, windFromDeg: live.windFromDeg, fireSeason: [6, 7, 8, 9, 10].includes(new Date().getMonth()) }
      : custom;

  // ---------- model ----------
  const breaks = useMemo(() => {
    if (!data) return new Uint8Array(0);
    const { ls, dLon, dLat } = data;
    const m = new Uint8Array(ls.nx * ls.ny);
    for (const line of breakLines) {
      for (let k = 1; k < line.length; k++) {
        const [x0, y0] = line[k - 1], [x1, y1] = line[k];
        const steps = Math.max(1, Math.ceil(Math.hypot((x1 - x0) / dLon, (y1 - y0) / dLat) * 2));
        for (let s = 0; s <= steps; s++) {
          const c = lonLatToCell(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps, ls, dLon, dLat);
          if (c < 0) continue;
          // ~90 m wide fuel break: the cell and its neighbours
          const i = c % ls.nx, j = (c - i) / ls.nx;
          for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
            const ii = i + di, jj = j + dj;
            if (ii >= 0 && jj >= 0 && ii < ls.nx && jj < ls.ny) m[jj * ls.nx + ii] = 1;
          }
        }
      }
    }
    return m;
  }, [data, breakLines]);

  const weather: Weather = useMemo(() => ({ wind10mMph: wx.windMph, windFromDeg: wx.windFromDeg, moisture: moistureFor(wx) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [wx.tempF, wx.rh, wx.windMph, wx.windFromDeg, wx.fireSeason]);

  const cf = useMemo(() => data ? cellFire(data.ls, weather, breaks, { ...DEFAULT_CANOPY, enabled: canopyOn }) : null,
    [data, weather, breaks, canopyOn]);

  const arrival = useMemo(() => {
    if (!data || !cf || !ignition) return null;
    const c = lonLatToCell(ignition[0], ignition[1], data.ls, data.dLon, data.dLat);
    if (c < 0) return null;
    return arrivalTimes(data.ls, cf, [c], MAX_MIN);
  }, [data, cf, ignition]);

  // the same fire with no firebreaks, to show what the breaks saved
  const baseline = useMemo(() => {
    if (!data || !ignition || breakLines.length === 0) return null;
    const c = lonLatToCell(ignition[0], ignition[1], data.ls, data.dLon, data.dLat);
    if (c < 0) return null;
    const cf0 = cellFire(data.ls, weather, new Uint8Array(data.ls.nx * data.ls.ny), { ...DEFAULT_CANOPY, enabled: canopyOn });
    return arrivalTimes(data.ls, cf0, [c], MAX_MIN);
  }, [data, ignition, breakLines.length, weather, canopyOn]);

  const endT = useMemo(() => {
    if (!arrival) return MAX_MIN;
    let m = 0; for (const a of arrival) if (a <= MAX_MIN && a > m) m = a;
    if (baseline) for (const a of baseline) if (a <= MAX_MIN && a > m) m = a;
    return Math.min(MAX_MIN, Math.ceil(m) + 2);
  }, [arrival, baseline]);

  const roadCuts = useMemo(() => {
    if (!data || !arrival) return [];
    const { nx, ny } = data.ls;
    return data.roads.map((rd) => {
      let cut = Infinity;
      for (const c of rd.cells) {
        const i = c % nx, j = (c - i) / nx;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const ii = i + di, jj = j + dj;
          if (ii >= 0 && jj >= 0 && ii < nx && jj < ny) cut = Math.min(cut, arrival[jj * nx + ii]);
        }
      }
      return { name: rd.name, cut };
    }).filter((r) => r.cut <= MAX_MIN).sort((a, b) => a.cut - b.cut);
  }, [data, arrival]);

  // ---------- stats at time t ----------
  const tMin = Math.floor(t);
  const stats = useMemo(() => {
    if (!data || !cf || !arrival) return null;
    const { ls } = data;
    const cellHa = (ls.dxM * ls.dyM) / 1e4;
    let burned = 0, crown = 0, maxFlame = 0, maxRos = 0, devHa = 0;
    for (let c = 0; c < arrival.length; c++) {
      if (arrival[c] > tMin) continue;
      burned++;
      if (cf.crown[c]) crown++;
      maxFlame = Math.max(maxFlame, cf.flameM[c]);
      maxRos = Math.max(maxRos, cf.rosMax[c]);
    }
    // developed land within one cell (~30 m) of burned ground
    for (let c = 0; c < arrival.length; c++) {
      const b = ls.built[c]; if (!b) continue;
      const i = c % ls.nx, j = (c - i) / ls.nx;
      let hit = false;
      for (let dj = -1; dj <= 1 && !hit; dj++) for (let di = -1; di <= 1 && !hit; di++) {
        const ii = i + di, jj = j + dj;
        if (ii >= 0 && jj >= 0 && ii < ls.nx && jj < ls.ny && arrival[jj * ls.nx + ii] <= tMin) hit = true;
      }
      if (hit) devHa += (b / 100) * cellHa;
    }
    let baseHa: number | null = null;
    if (baseline) { let b = 0; for (const a of baseline) if (a <= tMin) b++; baseHa = b * cellHa; }
    return { burnedHa: burned * cellHa, baseHa, crownPct: burned ? (100 * crown) / burned : 0, maxFlame, maxRosKmh: (maxRos * 60) / 1000, devHa };
  }, [data, cf, arrival, baseline, tMin]);

  // ---------- draw fire overlay ----------
  useEffect(() => {
    const cv = canvasRef.current;
    if (!data) return;
    const { nx, ny } = data.ls;
    if (cv.width !== nx) { cv.width = nx; cv.height = ny; }
    const ctx = cv.getContext("2d")!;
    const img = ctx.createImageData(nx, ny);
    if (arrival && cf) {
      for (let c = 0; c < arrival.length; c++) {
        const a = arrival[c];
        if (a > t) continue;
        const fl = cf.flameM[c];
        const front = cf.crown[c] ? COLORS.crown : fl < 1.2 ? COLORS.low : fl < 2.4 ? COLORS.mid : COLORS.high;
        const age = t - a;
        const k = Math.min(1, Math.max(0, (age - 6) / 25)); // fade from flame colour to char
        const o = c * 4;
        img.data[o] = front[0] * (1 - k) + COLORS.burned[0] * k;
        img.data[o + 1] = front[1] * (1 - k) + COLORS.burned[1] * k;
        img.data[o + 2] = front[2] * (1 - k) + COLORS.burned[2] * k;
        img.data[o + 3] = 235 - 75 * k;
      }
    }
    ctx.putImageData(img, 0, 0);
    const src = mapRef.current?.getSource("fire") as maplibregl.CanvasSource | undefined;
    src?.play(); src?.pause(); // push the new frame
  }, [data, arrival, cf, t, mapReady]);

  // ---------- playback ----------
  useEffect(() => {
    if (!playing) return;
    let raf = 0, last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) / 1000; last = now;
      setT((prev) => {
        const nt = prev + dt * 6; // 6 simulated minutes per second
        if (nt >= endT) { setPlaying(false); return endT; }
        return nt;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, endT]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code === "Space" && (e.target as HTMLElement).tagName !== "INPUT") { e.preventDefault(); setPlaying((p) => !p); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // restart the clock whenever the fire itself changes
  useEffect(() => { setT(0); if (arrival) setPlaying(true); }, [arrival]);

  // ---------- map ----------
  useEffect(() => {
    if (!data || mapRef.current || !mapDiv.current) return;
    const map = new maplibregl.Map({
      container: mapDiv.current,
      center: [-122.222, 37.856], zoom: 14, pitch: 60, bearing: -30, maxPitch: 75,
      attributionControl: { compact: true },
      // free, keyless vector basemap (OpenStreetMap data)
      style: "https://tiles.openfreemap.org/styles/dark",
    });
    map.on("load", () => {
      const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
      const empty = { type: "FeatureCollection" as const, features: [] };
      const dem = (attribution?: string) => ({
        type: "raster-dem" as const, encoding: "terrarium" as const, tileSize: 256, maxzoom: 14,
        tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"], ...(attribution ? { attribution } : {}),
      });
      map.addSource("dem", dem("Terrain: AWS Terrain Tiles"));
      map.addSource("demhs", dem());
      map.addSource("fire", { type: "canvas", canvas: canvasRef.current, animate: false, coordinates: [[west, north], [east, north], [east, south], [west, south]] });
      map.addSource("breaks", { type: "geojson", data: empty });
      map.addSource("ignition", { type: "geojson", data: empty });
      map.addSource("roads", { type: "geojson", data: empty });
      map.addSource("bounds", { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: [[west, north], [east, north], [east, south], [west, south], [west, north]] } } });
      map.addLayer({ id: "hillshade", type: "hillshade", source: "demhs", paint: { "hillshade-exaggeration": 0.5, "hillshade-shadow-color": "#000000", "hillshade-highlight-color": "#6b7280" } }, firstSymbol);
      map.addLayer({ id: "fire", type: "raster", source: "fire", paint: { "raster-opacity": 0.92, "raster-fade-duration": 0, "raster-resampling": "linear" } }, firstSymbol);
      map.addLayer({ id: "roads", type: "line", source: "roads", paint: { "line-width": 3, "line-color": ["case", ["get", "cut"], "#ff3b30", "#7dd3fc"], "line-opacity": 0.9 } });
      map.addLayer({ id: "breaks", type: "line", source: "breaks", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-width": 6, "line-color": "#34d399", "line-opacity": 0.9 } });
      map.addLayer({ id: "bounds", type: "line", source: "bounds", paint: { "line-color": "#94a3b8", "line-width": 1, "line-dasharray": [2, 2], "line-opacity": 0.6 } });
      map.addLayer({ id: "ignition", type: "circle", source: "ignition", paint: { "circle-radius": 7, "circle-color": "#fff", "circle-stroke-color": "#ff3b30", "circle-stroke-width": 3 } });
      map.setTerrain({ source: "dem", exaggeration: 1.4 });
      setMapReady(true);
    });
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    mapRef.current = map;

    map.on("click", (e) => {
      if (modeRef.current !== "ignite") return;
      setIgnition([e.lngLat.lng, e.lngLat.lat]);
    });

    let drawing: [number, number][] | null = null;
    map.on("mousedown", (e) => {
      if (modeRef.current !== "break") return;
      e.preventDefault();
      map.dragPan.disable();
      drawing = [[e.lngLat.lng, e.lngLat.lat]];
    });
    map.on("mousemove", (e) => {
      if (!drawing) return;
      drawing.push([e.lngLat.lng, e.lngLat.lat]);
      const src = map.getSource("breaks") as GeoJSONSource;
      src.setData({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: drawing } });
    });
    map.on("mouseup", () => {
      if (!drawing) return;
      const line = drawing; drawing = null;
      map.dragPan.enable();
      if (line.length > 1) setBreakLines((ls) => [...ls, line]);
    });
    return () => { map.remove(); mapRef.current = null; setMapReady(false); };
  }, [data]);

  // keep vector layers in sync with state
  useEffect(() => {
    const map = mapRef.current; if (!map) return;
    const set = () => {
      (map.getSource("breaks") as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: breakLines.map((l) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: l } })),
      });
      (map.getSource("ignition") as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: ignition ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: ignition } }] : [],
      });
    };
    if (mapReady) set();
  }, [breakLines, ignition, mapReady]);

  useEffect(() => {
    const map = mapRef.current; if (!map || !data) return;
    const cutAt = new Map(roadCuts.map((r) => [r.name, r.cut]));
    const set = () => (map.getSource("roads") as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: data.roads.flatMap((rd) => rd.lines.map((l) => ({
        type: "Feature" as const, properties: { name: rd.name, cut: (cutAt.get(rd.name) ?? Infinity) <= t },
        geometry: { type: "LineString" as const, coordinates: l },
      }))),
    });
    if (mapReady) set();
  }, [data, roadCuts, t, mapReady]);

  useEffect(() => {
    const map = mapRef.current; if (!map) return;
    map.getCanvas().style.cursor = mode === "break" ? "crosshair" : "pointer";
  }, [mode, data]);

  const moist = moistureFor(wx);
  const setC = (p: Partial<Wx>) => { setScenario("custom"); setCustom({ ...wx, ...p }); };

  return (
    <div className="app">
      <aside className="panel">
        <header>
          <h1>Firebreak</h1>
          <p className="tag">Watch a wildfire move across the real Berkeley & Oakland hills, then change the outcome.</p>
        </header>

        <section>
          <h2>1 · Weather</h2>
          <div className="seg">
            <button className={scenario === "live" ? "on" : ""} onClick={() => setScenario("live")} disabled={!live}>
              Right now{liveErr ? " (offline)" : ""}
            </button>
            <button className={scenario === "1991" ? "on" : ""} onClick={() => setScenario("1991")}>Oct 20, 1991</button>
            <button className={scenario === "custom" ? "on" : ""} onClick={() => setC({})}>Custom</button>
          </div>
          <p className="note">
            {scenario === "live" && live && <>Live from Open-Meteo, {new Date(live.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })} PT.</>}
            {scenario === "1991" && <>A Diablo-wind day like the Oakland Hills (Tunnel) Fire: hot, very dry, strong northeast wind. Approximate values.</>}
            {scenario === "custom" && <>Drag the sliders.</>}
          </p>
          <div className="wind">
            <svg viewBox="-20 -20 40 40" width="54" height="54" aria-label="wind direction">
              <circle r="18" fill="none" stroke="#334155" />
              <g transform={`rotate(${wx.windFromDeg + 180})`}>
                <path d="M0,-14 L5,-4 L1.5,-5 L1.5,12 L-1.5,12 L-1.5,-5 L-5,-4 Z" fill="#7dd3fc" />
              </g>
              <text y="-22" fontSize="7" textAnchor="middle" fill="#64748b">N</text>
            </svg>
            <div>
              <b>{wx.windMph.toFixed(0)} mph</b> from the {compass(wx.windFromDeg)}<br />
              {wx.tempF.toFixed(0)}°F · {wx.rh.toFixed(0)}% humidity<br />
              <span className="dim">dead fuel {(moist.d1 * 100).toFixed(1)}% moisture · {wx.fireSeason ? "fire season" : "wet season"}</span>
            </div>
          </div>
          <label>Wind speed <span>{wx.windMph.toFixed(0)} mph</span>
            <input type="range" min={0} max={50} value={wx.windMph} onChange={(e) => setC({ windMph: +e.target.value })} /></label>
          <label>Wind from <span>{wx.windFromDeg.toFixed(0)}° {compass(wx.windFromDeg)}</span>
            <input type="range" min={0} max={359} value={wx.windFromDeg} onChange={(e) => setC({ windFromDeg: +e.target.value })} /></label>
          <label>Humidity <span>{wx.rh.toFixed(0)}%</span>
            <input type="range" min={5} max={100} value={wx.rh} onChange={(e) => setC({ rh: +e.target.value })} /></label>
          <div className="row">
            <label className="chk"><input type="checkbox" checked={wx.fireSeason} onChange={(e) => setC({ fireSeason: e.target.checked })} /> Fire season (dry plants)</label>
            <label className="chk"><input type="checkbox" checked={canopyOn} onChange={(e) => setCanopyOn(e.target.checked)} /> Crown fire</label>
          </div>
        </section>

        <section>
          <h2>2 · Start a fire</h2>
          <div className="seg">
            <button className={mode === "ignite" ? "on" : ""} onClick={() => setMode("ignite")}>🔥 Click to ignite</button>
            <button className={mode === "break" ? "on" : ""} onClick={() => setMode("break")}>✏️ Draw firebreak</button>
          </div>
          <div className="row">
            <button className="ghost" onClick={() => setIgnition(DEMO_IGNITION)}>1991 ignition point</button>
            <button className="ghost" onClick={() => setBreakLines([])} disabled={!breakLines.length}>Clear firebreaks</button>
          </div>
          {!ignition && <p className="note">Click anywhere inside the dashed box, or use the 1991 ignition point.</p>}
        </section>

        {arrival && stats && (
          <section>
            <h2>3 · What happens</h2>
            <div className="clock">
              <button className="play" onClick={() => { if (t >= endT) setT(0); setPlaying(!playing); }}>{playing ? "❚❚" : "▶"}</button>
              <input type="range" min={0} max={endT} step={0.5} value={t} onChange={(e) => { setPlaying(false); setT(+e.target.value); }} />
              <span className="time">{fmtT(t)}</span>
            </div>
            {stats.baseHa !== null && stats.baseHa > 0 && (
              <div className="saved">
                Your firebreaks: <b>{stats.burnedHa.toFixed(0)} ha</b> burned vs <b>{stats.baseHa.toFixed(0)} ha</b> without them
                {stats.baseHa > stats.burnedHa && <> · <b className="good">{(100 * (1 - stats.burnedHa / stats.baseHa)).toFixed(0)}% less</b></>}
              </div>
            )}
            <div className="stats">
              <div><b>{stats.burnedHa < 10 ? stats.burnedHa.toFixed(1) : stats.burnedHa.toFixed(0)}</b><span>hectares burned</span></div>
              <div><b>{stats.maxRosKmh.toFixed(1)}</b><span>km/h fastest spread</span></div>
              <div><b>{stats.devHa.toFixed(1)}</b><span>ha of homes & roads reached</span></div>
              <div><b>{stats.crownPct.toFixed(0)}%</b><span>burning as crown fire</span></div>
            </div>
            {data && data.roads.length > 0 && (
              <div className="roads">
                <h3>Evacuation roads</h3>
                {roadCuts.length === 0 && <p className="note">No named main road is reached within 6 hours.</p>}
                <ul>
                  {roadCuts.slice(0, 6).map((r) => (
                    <li key={r.name} className={r.cut <= t ? "cut" : ""}>
                      <span>{r.name}</span><span>{r.cut <= t ? "cut" : "open"} · reached at {fmtT(r.cut)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        <section className="legend">
          <div><i style={{ background: "rgb(255,210,63)" }} />Flames under 1.2 m: crews can attack directly</div>
          <div><i style={{ background: "rgb(255,140,26)" }} />1.2–2.4 m: needs engines and dozers</div>
          <div><i style={{ background: "rgb(240,60,20)" }} />Over 2.4 m: too intense to attack head-on</div>
          <div><i style={{ background: "rgb(255,40,110)" }} />Crown fire: burning through the treetops</div>
          <div><i style={{ background: "rgb(120,34,28)" }} />Burned</div>
          <p className="dim">Flame-length classes from the US Forest Service fire suppression "hauling chart" (Andrews & Rothermel 1982).</p>
        </section>

        <section>
          <button className="ghost wide" onClick={() => setShowHow(!showHow)}>{showHow ? "Hide" : "How it works"} · the science</button>
          {showHow && (
            <div className="how">
              <p><b>Rothermel spread model.</b> Each 30 m cell's spread rate comes from Rothermel's (1972) equation, the one behind the US Forest Service's BehavePlus and FARSITE:</p>
              <p className="eq">R = I<sub>R</sub> ξ (1 + φ<sub>w</sub> + φ<sub>s</sub>) / (ρ<sub>b</sub> ε Q<sub>ig</sub>)</p>
              <p>I<sub>R</sub> is how much heat the burning fuel releases. φ<sub>w</sub> and φ<sub>s</sub> are the boosts from wind and slope, added as vectors. ρ<sub>b</sub> ε Q<sub>ig</sub> is the heat needed to ignite the fuel ahead. Our code reproduces the published fuel-model table (Anderson 1982) within 10% for 6 of 7 fuel models.</p>
              <p><b>Fire shape.</b> Wind stretches the fire into an ellipse. Spread in any direction is R(θ) = R<sub>max</sub>(1−e)/(1−e cos θ).</p>
              <p><b>Crown fire.</b> If the surface fire is hotter than Van Wagner's (1977) threshold, it climbs into the trees and spreads at Rothermel's (1991) crown-fire rate.</p>
              <p><b>Fire growth.</b> Dijkstra's shortest-path algorithm finds the earliest time fire can reach every cell (the minimum-travel-time method used by FlamMap).</p>
              <p><b>Data.</b> Terrain: AWS Terrain Tiles. Vegetation: ESA WorldCover 2021 (10 m), mapped to fuel models. Weather: Open-Meteo. Fuel moisture: Simard (1968) equilibrium moisture.</p>
              <p><b>Not modelled.</b> Wind-blown embers (spotting), houses igniting each other, and wind bending around hills. The real 1991 fire burned about 620 ha, mostly through embers and houses, so this model under-predicts it.</p>
            </div>
          )}
        </section>
      </aside>
      <main ref={mapDiv} className="map" />
      {!data && <div className="loading">Loading terrain and vegetation…</div>}
    </div>
  );
}
