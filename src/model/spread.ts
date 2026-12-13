/**
 * Landscape fire growth by minimum travel time (Finney 2002, as in FlamMap):
 * every 30 m cell gets an elliptical Rothermel spread rate from its own fuel,
 * slope and aspect plus the shared wind; Dijkstra's algorithm then finds the
 * earliest time fire can reach each cell from the ignition point(s).
 *
 * Crown fire: Van Wagner, C.E. 1977. Conditions for the start and spread of
 * crown fire. Can. J. For. Res. 7. Rothermel, R.C. 1991. Predicting behavior and
 * size of crown fires in the Northern Rocky Mountains. Res. Pap. INT-438.
 * Not modelled: ember spotting and house-to-house spread.
 */
import { FUEL_MODELS, NON_BURNABLE } from "./fuels";
import { fuelBed, spread, rosInDirection, type Moisture } from "./rothermel";

export interface Landscape {
  nx: number; ny: number;
  dxM: number; dyM: number;
  elev: Float32Array;  // metres, row 0 = north
  fuel: Uint8Array;    // fuel model id, 0 = non-burnable
  built: Uint8Array;   // built-up fraction 0..100
}

export interface Weather {
  /** 10 m wind speed, mi/h (what weather stations and Open-Meteo report) */
  wind10mMph: number;
  /** direction the wind blows FROM, degrees clockwise from north */
  windFromDeg: number;
  moisture: Moisture;
}

/**
 * Canopy assumptions for tree-covered cells (our assumption, not measured):
 * East Bay eucalyptus / Monterey pine with bark-strip ladder fuels.
 */
export interface Canopy { baseHeightM: number; foliarMoisturePct: number; enabled: boolean }
export const DEFAULT_CANOPY: Canopy = { baseHeightM: 2, foliarMoisturePct: 100, enabled: true };

export interface CellFire {
  rosMax: Float32Array;   // m/min
  heading: Float32Array;  // radians from north
  ecc: Float32Array;
  flameM: Float32Array;   // flame length at the head, m
  tanSlope: Float32Array;
  crown: Uint8Array;      // 1 = fire runs through the canopy here
}

const FT = 0.3048;

/** Horn (1981) slope and aspect from the elevation grid. */
export function terrain(ls: Landscape) {
  const { nx, ny, dxM, dyM, elev } = ls;
  const tanSlope = new Float32Array(nx * ny);
  const upslope = new Float32Array(nx * ny);
  const z = (i: number, j: number) => elev[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const a = z(i - 1, j - 1), b = z(i, j - 1), c = z(i + 1, j - 1);
    const d = z(i - 1, j), f = z(i + 1, j);
    const g = z(i - 1, j + 1), h = z(i, j + 1), k = z(i + 1, j + 1);
    const dzdx = ((c + 2 * f + k) - (a + 2 * d + g)) / (8 * dxM);   // + east
    const dzdy = ((a + 2 * b + c) - (g + 2 * h + k)) / (8 * dyM);   // + north (row 0 is north)
    tanSlope[j * nx + i] = Math.hypot(dzdx, dzdy);
    upslope[j * nx + i] = Math.atan2(dzdx, dzdy);
  }
  return { tanSlope, upslope };
}

export function cellFire(ls: Landscape, w: Weather, breaks: Uint8Array, canopy: Canopy = DEFAULT_CANOPY): CellFire {
  const n = ls.nx * ls.ny;
  const out: CellFire = {
    rosMax: new Float32Array(n), heading: new Float32Array(n), ecc: new Float32Array(n),
    flameM: new Float32Array(n), tanSlope: new Float32Array(n), crown: new Uint8Array(n),
  };
  // Van Wagner (1977) critical surface intensity for crown fire initiation, kW/m
  const i0 = Math.pow(0.010 * canopy.baseHeightM * (460 + 25.9 * canopy.foliarMoisturePct), 1.5);
  const fm10 = fuelBed(FUEL_MODELS[10], w.moisture);
  const { tanSlope, upslope } = terrain(ls);
  out.tanSlope = tanSlope;
  const windTo = ((w.windFromDeg + 180) % 360) * (Math.PI / 180);
  // 10 m -> 20 ft wind (standard 1.15 reduction), then to midflame by fuel model
  const wind20ftFtMin = (w.wind10mMph / 1.15) * 88;
  const beds = new Map<number, ReturnType<typeof fuelBed>>();
  for (let c = 0; c < n; c++) {
    const id = ls.fuel[c];
    if (id === NON_BURNABLE || breaks[c]) continue;
    const fm = FUEL_MODELS[id];
    if (!beds.has(id)) beds.set(id, fuelBed(fm, w.moisture));
    const s = spread(beds.get(id)!, wind20ftFtMin * fm.waf, windTo, tanSlope[c], upslope[c]);
    out.rosMax[c] = s.rosMax * FT;
    out.heading[c] = s.heading;
    out.ecc[c] = s.ecc;
    out.flameM[c] = s.flameFt * FT;
    // Crown fire in tree cover (Rothermel 1991; Scott & Reinhardt 2001):
    // active crown spread = 3.34 x fuel model 10 spread at 0.4 x 20-ft wind.
    if (canopy.enabled && id === 10 && s.intensity * 3.4613 >= i0) {
      const cr = spread(fm10, wind20ftFtMin * 0.4, windTo, tanSlope[c], upslope[c]);
      const rosCrown = 3.34 * cr.rosMax;
      if (rosCrown > s.rosMax) {
        const lb = 1 + 0.125 * (w.wind10mMph / 1.15); // Rothermel 1991 crown fire shape
        out.rosMax[c] = rosCrown * FT;
        out.heading[c] = cr.heading;
        out.ecc[c] = Math.sqrt(lb * lb - 1) / lb;
        out.crown[c] = 1;
      }
    }
  }
  return out;
}

// 16-neighbour stencil; `via` cells must be burnable so fire cannot jump a firebreak
const STENCIL: { di: number; dj: number; via: [number, number][] }[] = [];
for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1],
  [1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]]) {
  let via: [number, number][] = [];
  if (Math.abs(di) === 1 && Math.abs(dj) === 1) via = [[di, 0], [0, dj]];
  else if (Math.abs(dj) === 2) via = [[0, Math.sign(dj)], [di, Math.sign(dj)]];
  else if (Math.abs(di) === 2) via = [[Math.sign(di), 0], [Math.sign(di), dj]];
  STENCIL.push({ di, dj, via });
}

class MinHeap {
  private t: number[] = []; private c: number[] = [];
  get size() { return this.t.length; }
  push(time: number, cell: number) {
    const t = this.t, c = this.c; let i = t.length; t.push(time); c.push(cell);
    while (i > 0) { const p = (i - 1) >> 1; if (t[p] <= time) break; t[i] = t[p]; c[i] = c[p]; i = p; }
    t[i] = time; c[i] = cell;
  }
  pop(): [number, number] {
    const t = this.t, c = this.c; const rt = t[0], rc = c[0];
    const lt = t.pop()!, lc = c.pop()!;
    if (t.length) {
      let i = 0; const n = t.length;
      for (;;) {
        const l = 2 * i + 1; if (l >= n) break;
        const r = l + 1; const m = r < n && t[r] < t[l] ? r : l;
        if (t[m] >= lt) break; t[i] = t[m]; c[i] = c[m]; i = m;
      }
      t[i] = lt; c[i] = lc;
    }
    return [rt, rc];
  }
}

/** Fire arrival time (minutes after ignition) for every cell; Infinity if never reached. */
export function arrivalTimes(ls: Landscape, cf: CellFire, ignitions: number[], maxMinutes: number): Float32Array {
  const { nx, ny, dxM, dyM } = ls;
  const arr = new Float32Array(nx * ny).fill(Infinity);
  const heap = new MinHeap();
  for (const c of ignitions) if (cf.rosMax[c] > 0) { arr[c] = 0; heap.push(0, c); }
  const burnable = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < ny && cf.rosMax[j * nx + i] > 0;
  while (heap.size) {
    const [t, c] = heap.pop();
    if (t > arr[c] || t > maxMinutes) continue;
    const i = c % nx, j = (c - i) / nx;
    for (const s of STENCIL) {
      const ni = i + s.di, nj = j + s.dj;
      if (!burnable(ni, nj)) continue;
      if (!s.via.every(([a, b]) => burnable(i + a, j + b))) continue;
      const ex = s.di * dxM, ny_ = -s.dj * dyM;   // rows grow southward
      const dist = Math.hypot(ex, ny_);
      const dir = Math.atan2(ex, ny_);
      const nc = nj * nx + ni;
      const r1 = rosInDirection(cf.rosMax[c], cf.heading[c], cf.ecc[c], dir);
      const r2 = rosInDirection(cf.rosMax[nc], cf.heading[nc], cf.ecc[nc], dir);
      const nt = t + (dist / 2) * (1 / r1 + 1 / r2);
      if (nt < arr[nc]) { arr[nc] = nt; heap.push(nt, nc); }
    }
  }
  return arr;
}
