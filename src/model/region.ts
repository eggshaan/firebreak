export interface Bbox { west: number; south: number; east: number; north: number }
export interface RegionDef { id: string; name: string; bbox: Bbox; cellMeters: number }

/** Berkeley / Oakland hills: Tilden, Grizzly Peak, Claremont Canyon, the 1991 Tunnel Fire area. */
export const REGION: RegionDef = {
  id: "berkeley-oakland-hills",
  name: "Berkeley & Oakland Hills",
  bbox: { west: -122.265, south: 37.83, east: -122.165, north: 37.905 },
  cellMeters: 30,
};

const M_PER_DEG_LAT = 111_320;

export function gridShape(r: RegionDef) {
  const midLat = ((r.bbox.south + r.bbox.north) / 2) * (Math.PI / 180);
  const dLat = r.cellMeters / M_PER_DEG_LAT;
  const dLon = r.cellMeters / (M_PER_DEG_LAT * Math.cos(midLat));
  const nx = Math.round((r.bbox.east - r.bbox.west) / dLon);
  const ny = Math.round((r.bbox.north - r.bbox.south) / dLat);
  // exact cell sizes after rounding, in degrees and metres
  const dLonE = (r.bbox.east - r.bbox.west) / nx;
  const dLatE = (r.bbox.north - r.bbox.south) / ny;
  return {
    nx, ny, dLon: dLonE, dLat: dLatE,
    dxM: dLonE * M_PER_DEG_LAT * Math.cos(midLat),
    dyM: dLatE * M_PER_DEG_LAT,
  };
}
