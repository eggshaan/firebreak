import { REGION, gridShape } from "./model/region";
import type { Landscape } from "./model/spread";

export interface Road { name: string; cls: string; lines: [number, number][][]; cells: number[] }
export interface RegionData { ls: Landscape; roads: Road[]; sources: Record<string, string>; dLon: number; dLat: number }

const b64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function loadRegion(): Promise<RegionData> {
  const r = await (await fetch(`${import.meta.env.BASE_URL}data/region.json`)).json();
  const g = gridShape(REGION);
  const eb = b64(r.elevDm);
  const e16 = new Int16Array(eb.buffer, eb.byteOffset, eb.byteLength / 2);
  const ls: Landscape = {
    nx: r.nx, ny: r.ny, dxM: g.dxM, dyM: g.dyM,
    elev: Float32Array.from(e16, (v) => v / 10),
    fuel: b64(r.fuel), built: b64(r.built),
  };
  const roads: Road[] = (r.roads ?? []).map((rd: Omit<Road, "cells">) => {
    const cells = new Set<number>();
    for (const line of rd.lines) {
      for (let k = 1; k < line.length; k++) {
        const [x0, y0] = line[k - 1], [x1, y1] = line[k];
        const steps = Math.max(1, Math.ceil(Math.hypot((x1 - x0) / g.dLon, (y1 - y0) / g.dLat) * 3));
        for (let s = 0; s <= steps; s++) {
          const c = lonLatToCell(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps, ls, g.dLon, g.dLat);
          if (c >= 0) cells.add(c);
        }
      }
    }
    return { ...rd, cells: [...cells] };
  }).filter((rd: Road) => rd.cells.length > 10);
  return { ls, roads, sources: r.sources, dLon: g.dLon, dLat: g.dLat };
}

export function lonLatToCell(lon: number, lat: number, ls: Landscape, dLon: number, dLat: number) {
  const i = Math.floor((lon - REGION.bbox.west) / dLon);
  const j = Math.floor((REGION.bbox.north - lat) / dLat);
  if (i < 0 || j < 0 || i >= ls.nx || j >= ls.ny) return -1;
  return j * ls.nx + i;
}

export interface LiveWeather { tempF: number; rh: number; windMph: number; windFromDeg: number; time: string }

export async function fetchLiveWeather(lat: number, lon: number): Promise<LiveWeather> {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&current=temperature_2m,relative_humidity_2m,wind_speed_10m,wind_direction_10m` +
    `&wind_speed_unit=mph&temperature_unit=fahrenheit&timezone=America%2FLos_Angeles`;
  const j = await (await fetch(u)).json();
  return {
    tempF: j.current.temperature_2m, rh: j.current.relative_humidity_2m,
    windMph: j.current.wind_speed_10m, windFromDeg: j.current.wind_direction_10m, time: j.current.time,
  };
}
