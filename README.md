# Firebreak

**Watch a wildfire move across the real Berkeley & Oakland hills, then change the outcome.**

Firebreak is a browser wildfire simulator built on the same physics the US Forest Service uses (Rothermel's surface fire spread model), running on real terrain, real vegetation and live weather. Click to start a fire, watch it run uphill and downwind in 3D, see which evacuation roads it cuts and when, then draw a firebreak and see how much it saves.

Built for **STEM for Tomorrow 2026** (Environmental Science & Sustainability / Mathematics & Physics).

## Try it

**Live demo: https://firebreak-phi.vercel.app/** (press "Oct 20, 1991", then "1991 ignition point").

Or run it locally:

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # model validation tests
```

1. Pick the weather: **Right now** (live from Open-Meteo), **Oct 20, 1991** (a Diablo-wind day like the Oakland Hills Tunnel Fire), or **Custom**.
2. Click the map to ignite, or press **1991 ignition point**.
3. Press play (or Space). Watch the fire, the stats and the evacuation-road list.
4. Switch to **Draw firebreak**, drag a line across the fire's path, and compare the area burned with and without it.

## The science

| Piece | Method | Source |
|---|---|---|
| Spread rate in each 30 m cell | Rothermel surface fire spread model with Albini's modifications | Rothermel 1972 (INT-115); Albini 1976 (INT-30); Andrews 2018 (RMRS-GTR-371) |
| Fuels | 13 standard fire behavior fuel models (we use 1, 5, 10) | Anderson 1982 (INT-122) |
| Wind + slope | Added as vectors to find the direction of fastest spread | Rothermel 1972; BehavePlus |
| Fire shape | Ellipse from effective wind speed; R(θ) = R<sub>max</sub>(1−e)/(1−e cos θ) | Anderson 1983; Rothermel 1991 |
| Crown fire | Starts when surface intensity exceeds Van Wagner's threshold; spreads at 3.34 × fuel model 10 rate | Van Wagner 1977; Rothermel 1991; Scott & Reinhardt 2001 |
| Fire growth across the map | Minimum travel time: Dijkstra's algorithm over a 16-neighbour grid | Finney 2002 (FlamMap) |
| Fine fuel moisture | Equilibrium moisture content from temperature and humidity | Simard 1968 (NFDRS) |
| Flame length | Byram's equation from fireline intensity | Byram 1959 |
| Colour classes | Fire suppression interpretation ("hauling") chart | Andrews & Rothermel 1982 |

### Validation

`src/model/rothermel.test.ts` checks our Rothermel implementation against the rate-of-spread and flame-length table published in Anderson (1982), pages 8, 12 and 15 (8% dead fuel moisture, 100% live, 5 mi/h midflame wind, flat ground):

| Fuel model | Published ROS (ch/h) | Ours | Published flame (ft) | Ours |
|---|---|---|---|---|
| 1 Short grass | 78 | 81.1 | 4 | 4.1 |
| 2 Timber grass | 35 | 32.5 | 6 | 5.9 |
| 4 Chaparral | 75 | 71.4 | 19 | 18.7 |
| 5 Brush | 18 | **14.5** | 4 | 3.8 |
| 8 Closed timber litter | 1.6 | 1.8 | 1.0 | 1.0 |
| 9 Hardwood litter | 7.5 | 7.6 | 2.6 | 2.7 |
| 10 Timber litter + understory | 7.9 | 7.9 | 4.8 | 4.8 |

Six of seven models are within 10% of the published spread rates. Fuel model 5 is 19% low; we have not found the cause. (It covers only 73 of 81,454 cells in this region.)

## Data

| Layer | Source | Licence |
|---|---|---|
| Elevation (30 m grid) | AWS Terrain Tiles (terrarium), zoom 13 | see AWS Open Data registry |
| Vegetation → fuel models | ESA WorldCover 2021 v200, 10 m | CC BY 4.0 |
| Roads | OpenStreetMap via OpenFreeMap vector tiles | ODbL |
| Basemap | OpenFreeMap (OpenStreetMap / OpenMapTiles) | ODbL |
| Live weather | Open-Meteo | CC BY 4.0 |

`scripts/bake-region.ts` downloads the region once into `public/data/region.json`, so the app only fetches live weather at run time.

**Land cover → fuel crosswalk (our assumption):** tree cover → model 10 (eucalyptus / Monterey pine / oak-bay with understory), shrubland → model 5, grassland and cropland → model 1, mostly built-up (> 66%), water and bare → non-burnable. Tree cells use a 2 m canopy base height and 100% foliar moisture for the crown-fire check.

## Limitations

- **No ember spotting and no house-to-house spread.** These drove the real 1991 fire, which burned about 620 ha; this model under-predicts it (~150 ha in 6 hours with the 1991-like settings). The gap is a finding in itself: in wildland-urban fires, embers and houses matter as much as vegetation.
- Wind is uniform across the map (no terrain steering), and weather does not change during a run.
- The 1991 weather values are approximate, from published accounts, not station records.
- Fuel models come from a 10 m land-cover map, not field-surveyed fuels (e.g. LANDFIRE).
- This is an educational tool, not an operational fire-behavior prediction. Do not use it for evacuation decisions.

## How it was built

React + TypeScript + Vite, MapLibre GL for the 3D terrain map. The fire model (`src/model/`) is plain TypeScript with no dependencies: Rothermel, crown fire, and the travel-time solver together run in about 25 ms for the 81,454-cell grid.

### AI tools disclosure

This project was built during the hackathon with **Claude Code** (Anthropic's AI coding assistant). Claude Code proposed the idea (the author picked it from three options it suggested), researched the fire-science papers, wrote nearly all of the code and documentation, and ran the tests and browser checks. The author chose the project and approved each step. The validation numbers above come from running the tests, and the reference values were checked against the original Anderson (1982) report.

## Licence

MIT
