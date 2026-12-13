/**
 * Anderson (1982) standard fire behavior fuel models, as used by Rothermel's
 * surface spread model (BEHAVE / BehavePlus / FARSITE).
 * Source: Anderson, H.E. 1982. Aids to Determining Fuel Models for Estimating
 * Fire Behavior. USDA Forest Service GTR INT-122.
 *
 * Loads in tons/acre, SAV in 1/ft, depth in ft, dead moisture of extinction
 * in percent. Heat content 8000 Btu/lb for all classes.
 */
export interface FuelModel {
  id: number;
  name: string;
  load1h: number; load10h: number; load100h: number; loadLiveHerb: number; loadLiveWoody: number;
  sav1h: number; savLiveHerb: number; savLiveWoody: number;
  depth: number;
  mxDead: number;
  /** midflame wind adjustment factor for unsheltered fuel (Albini & Baughman 1979, as tabulated in BehavePlus) */
  waf: number;
  color: [number, number, number];
}

export const FUEL_MODELS: Record<number, FuelModel> = {
  1: { id: 1, name: "Short grass", load1h: 0.74, load10h: 0, load100h: 0, loadLiveHerb: 0, loadLiveWoody: 0, sav1h: 3500, savLiveHerb: 1500, savLiveWoody: 1500, depth: 1.0, mxDead: 12, waf: 0.36, color: [214, 196, 120] },
  2: { id: 2, name: "Timber (grass & understory)", load1h: 2.0, load10h: 1.0, load100h: 0.5, loadLiveHerb: 0.5, loadLiveWoody: 0, sav1h: 3000, savLiveHerb: 1500, savLiveWoody: 1500, depth: 1.0, mxDead: 15, waf: 0.36, color: [170, 170, 90] },
  4: { id: 4, name: "Chaparral", load1h: 5.01, load10h: 4.01, load100h: 2.0, loadLiveHerb: 0, loadLiveWoody: 5.01, sav1h: 2000, savLiveHerb: 1500, savLiveWoody: 1500, depth: 6.0, mxDead: 20, waf: 0.55, color: [140, 120, 60] },
  5: { id: 5, name: "Brush", load1h: 1.0, load10h: 0.5, load100h: 0, loadLiveHerb: 0, loadLiveWoody: 2.0, sav1h: 2000, savLiveHerb: 1500, savLiveWoody: 1500, depth: 2.0, mxDead: 20, waf: 0.42, color: [150, 150, 80] },
  8: { id: 8, name: "Closed timber litter", load1h: 1.5, load10h: 1.0, load100h: 2.5, loadLiveHerb: 0, loadLiveWoody: 0, sav1h: 2000, savLiveHerb: 1500, savLiveWoody: 1500, depth: 0.2, mxDead: 30, waf: 0.28, color: [80, 120, 70] },
  9: { id: 9, name: "Hardwood litter", load1h: 2.92, load10h: 0.41, load100h: 0.15, loadLiveHerb: 0, loadLiveWoody: 0, sav1h: 2500, savLiveHerb: 1500, savLiveWoody: 1500, depth: 0.2, mxDead: 25, waf: 0.28, color: [90, 130, 70] },
  10: { id: 10, name: "Timber (litter & understory)", load1h: 3.01, load10h: 2.0, load100h: 5.01, loadLiveHerb: 0, loadLiveWoody: 2.0, sav1h: 2000, savLiveHerb: 1500, savLiveWoody: 1500, depth: 1.0, mxDead: 25, waf: 0.36, color: [60, 110, 60] },
};

/** Fuel id 0 = non-burnable (urban, water, bare rock). */
export const NON_BURNABLE = 0;

/**
 * ESA WorldCover class -> fuel model. This crosswalk is our own assumption,
 * not an official one: East Bay hills tree cover is eucalyptus, Monterey pine
 * and oak-bay woodland with understory (FM10); shrubland is coastal scrub /
 * coyote brush (FM5); grassland is annual grass that is cured in fire season (FM1).
 */
export function landCoverToFuel(wc: number): number {
  switch (wc) {
    case 10: return 10; // tree cover
    case 20: return 5;  // shrubland
    case 30: return 1;  // grassland
    case 40: return 1;  // cropland
    case 100: return 1; // moss & lichen
    default: return NON_BURNABLE; // 50 built-up, 60 bare, 70 snow, 80 water, 90 wetland, 95 mangrove
  }
}
