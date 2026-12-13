/**
 * Bakes one study region into public/data/region.json so the app needs no
 * data servers at demo time (only live wind comes from Open-Meteo).
 *
 *  - Elevation: AWS Terrain Tiles (Mapzen "terrarium" encoding), zoom 13
 *  - Land cover: ESA WorldCover 2021 v200, 10 m, read as a window of the
 *    public Cloud-Optimized GeoTIFF on AWS (HTTP range requests)
 *  - Roads: OpenStreetMap, from OpenFreeMap vector tiles
 *
 * Run: npx tsx scripts/bake-region.ts
 */
import { fromUrl } from "geotiff";
import { PNG } from "pngjs";
import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { writeFileSync, mkdirSync } from "node:fs";
import { REGION, gridShape } from "../src/model/region";
import { landCoverToFuel } from "../src/model/fuels";

const { west, south, east, north } = REGION.bbox;
const { nx, ny, dLon, dLat } = gridShape(REGION);
console.log(`grid ${nx} x ${ny} = ${nx * ny} cells`);

// ---------- elevation ----------
const Z = 13;
const lon2x = (lon: number) => ((lon + 180) / 360) * 2 ** Z;
const lat2y = (lat: number) => {
  const r = (lat * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** Z;
};
const tiles = new Map<string, PNG>();
async function tile(tx: number, ty: number) {
  const k = `${tx}/${ty}`;
  if (!tiles.has(k)) {
    const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${tx}/${ty}.png`;
    const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
    tiles.set(k, PNG.sync.read(buf));
  }
  return tiles.get(k)!;
}
async function elevAt(lon: number, lat: number) {
  // bilinear sample in global pixel space
  const gx = lon2x(lon) * 256 - 0.5;
  const gy = lat2y(lat) * 256 - 0.5;
  const x0 = Math.floor(gx), y0 = Math.floor(gy);
  const fx = gx - x0, fy = gy - y0;
  const px = async (x: number, y: number) => {
    const t = await tile(Math.floor(x / 256), Math.floor(y / 256));
    const i = ((y % 256) * 256 + (x % 256)) * 4;
    return t.data[i] * 256 + t.data[i + 1] + t.data[i + 2] / 256 - 32768;
  };
  const a = await px(x0, y0), b = await px(x0 + 1, y0);
  const c = await px(x0, y0 + 1), d = await px(x0 + 1, y0 + 1);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

const elevDm = new Int16Array(nx * ny); // decimetres
for (let j = 0; j < ny; j++) {
  const lat = north - (j + 0.5) * dLat; // row 0 = north
  for (let i = 0; i < nx; i++) {
    const lon = west + (i + 0.5) * dLon;
    elevDm[j * nx + i] = Math.round((await elevAt(lon, lat)) * 10);
  }
}
console.log(`elevation: ${tiles.size} tiles`);

// ---------- land cover ----------
// WorldCover tiles are 3x3 degrees named by their SW corner; 1/12000 deg pixels.
const tileLat = Math.floor(south / 3) * 3;
const tileLon = Math.floor(west / 3) * 3;
const ns = (v: number) => (v >= 0 ? `N${String(v).padStart(2, "0")}` : `S${String(-v).padStart(2, "0")}`);
const ew = (v: number) => (v >= 0 ? `E${String(v).padStart(3, "0")}` : `W${String(-v).padStart(3, "0")}`);
const wcUrl = `https://esa-worldcover.s3.eu-central-1.amazonaws.com/v200/2021/map/ESA_WorldCover_10m_2021_v200_${ns(tileLat)}${ew(tileLon)}_Map.tif`;
const tiff = await fromUrl(wcUrl);
const img = await tiff.getImage();
const [ox, oy] = img.getOrigin();
const [rx, ry] = img.getResolution(); // ry negative
const col0 = Math.floor((west - ox) / rx), col1 = Math.ceil((east - ox) / rx);
const row0 = Math.floor((north - oy) / ry), row1 = Math.ceil((south - oy) / ry);
const ras = (await img.readRasters({ window: [col0, row0, col1, row1], samples: [0] })) as unknown as Uint8Array[];
const lc = ras[0];
const lw = col1 - col0;
console.log(`land cover window ${lw} x ${row1 - row0}`);

const fuel = new Uint8Array(nx * ny);
const built = new Uint8Array(nx * ny); // built-up fraction, 0..100
for (let j = 0; j < ny; j++) {
  for (let i = 0; i < nx; i++) {
    const cw = west + i * dLon, ce = cw + dLon;
    const cn = north - j * dLat, cs = cn - dLat;
    const c0 = Math.floor((cw - ox) / rx) - col0, c1 = Math.ceil((ce - ox) / rx) - col0;
    const r0 = Math.floor((cn - oy) / ry) - row0, r1 = Math.ceil((cs - oy) / ry) - row0;
    const counts = new Map<number, number>();
    let n = 0;
    for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) {
      const v = lc[r * lw + c];
      counts.set(v, (counts.get(v) ?? 0) + 1);
      n++;
    }
    const b = (counts.get(50) ?? 0) / n;
    built[j * nx + i] = Math.round(b * 100);
    // dominant class, but a cell that is mostly vegetation burns as that vegetation
    let best = 0, bestN = -1;
    for (const [k, v] of counts) if (k !== 50 && v > bestN) { best = k; bestN = v; }
    fuel[j * nx + i] = b > 0.66 || bestN <= 0 ? landCoverToFuel(50) : landCoverToFuel(best);
  }
}

// ---------- roads ----------
// Named main roads from OpenStreetMap, read from the OpenFreeMap vector tiles
// (the same tiles the app's basemap uses), layer "transportation_name".
const tilejson = await (await fetch("https://tiles.openfreemap.org/planet")).json() as { tiles: string[] };
const RZ = 14;
const rx0 = Math.floor(((west + 180) / 360) * 2 ** RZ), rx1 = Math.floor(((east + 180) / 360) * 2 ** RZ);
const ty = (lat: number) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** RZ); };
const ry0 = ty(north), ry1 = ty(south);
const MAIN = new Set(["motorway", "trunk", "primary", "secondary", "tertiary"]);
const byName = new Map<string, { name: string; cls: string; lines: [number, number][][] }>();
for (let x = rx0; x <= rx1; x++) for (let y = ry0; y <= ry1; y++) {
  const url = tilejson.tiles[0].replace("{z}", String(RZ)).replace("{x}", String(x)).replace("{y}", String(y));
  const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const layer = new VectorTile(new PbfReader(buf)).layers["transportation_name"];
  if (!layer) continue;
  for (let k = 0; k < layer.length; k++) {
    const f = layer.feature(k);
    const cls = String(f.properties.class), name = String(f.properties.name ?? "");
    if (!MAIN.has(cls) || !name) continue;
    const g = f.toGeoJSON(x, y, RZ).geometry;
    const lines = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    const r = byName.get(name) ?? { name, cls, lines: [] };
    for (const l of lines as number[][][]) r.lines.push(l.map(([lon, lat]) => [+lon.toFixed(5), +lat.toFixed(5)] as [number, number]));
    byName.set(name, r);
  }
}
const roads = [...byName.values()];
console.log(`roads: ${roads.length} named roads`);

const b64 = (a: ArrayBufferView) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString("base64");
mkdirSync("public/data", { recursive: true });
writeFileSync("public/data/region.json", JSON.stringify({
  id: REGION.id, bbox: REGION.bbox, nx, ny,
  sources: {
    elevation: "AWS Terrain Tiles (terrarium, z13)",
    landCover: "ESA WorldCover 10 m 2021 v200 (CC BY 4.0)",
    roads: "OpenStreetMap contributors (ODbL), via OpenFreeMap tiles",
  },
  elevDm: b64(elevDm), fuel: b64(fuel), built: b64(built), roads,
}));
const hist = new Map<number, number>();
fuel.forEach((f) => hist.set(f, (hist.get(f) ?? 0) + 1));
console.log("fuel model histogram", Object.fromEntries(hist));
