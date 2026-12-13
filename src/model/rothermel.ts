/**
 * Rothermel (1972) surface fire spread model with Albini (1976) modifications,
 * as implemented in BEHAVE / BehavePlus. Imperial units internally (lb, ft, min, Btu)
 * because every published coefficient is in those units.
 *
 * References
 *  - Rothermel, R.C. 1972. A mathematical model for predicting fire spread in
 *    wildland fuels. USDA FS Res. Pap. INT-115.
 *  - Albini, F.A. 1976. Estimating wildfire behavior and effects. GTR INT-30.
 *  - Andrews, P.L. 2018. The Rothermel surface fire spread model and associated
 *    developments: a comprehensive explanation. GTR RMRS-371.
 *  - Byram, G.M. 1959 (flame length from fireline intensity).
 */
import type { FuelModel } from "./fuels";

/** Fuel moisture as fractions (0.06 = 6%). */
export interface Moisture { d1: number; d10: number; d100: number; liveHerb: number; liveWoody: number }

const RHO_P = 32;      // oven-dry particle density, lb/ft^3
const S_T = 0.0555;    // total mineral content
const S_E = 0.010;     // effective (silica-free) mineral content
const HEAT = 8000;     // low heat content, Btu/lb
const TONS_PER_ACRE_TO_LB_PER_FT2 = 2000 / 43560;

interface Particle { w0: number; sav: number; m: number }

/** Albini size classes used to weight net fuel load. */
function sizeBin(sav: number) {
  if (sav >= 1200) return 0;
  if (sav >= 192) return 1;
  if (sav >= 96) return 2;
  if (sav >= 48) return 3;
  if (sav >= 16) return 4;
  return 5;
}

function moistureDamping(mf: number, mx: number) {
  if (mx <= 0 || mf >= mx) return 0;
  const r = mf / mx;
  return Math.max(0, 1 - 2.59 * r + 5.11 * r * r - 3.52 * r * r * r);
}

export interface FuelBedResult {
  /** no-wind, no-slope rate of spread, ft/min */
  r0: number;
  /** reaction intensity, Btu/ft^2/min */
  ir: number;
  /** characteristic surface-area-to-volume ratio, 1/ft */
  sigma: number;
  /** packing ratio and optimum packing ratio */
  beta: number; betaOp: number;
  /** wind coefficients */
  C: number; B: number; E: number;
}

/** Everything in Rothermel that does not depend on wind or slope. */
export function fuelBed(fm: FuelModel, m: Moisture): FuelBedResult {
  const k = TONS_PER_ACRE_TO_LB_PER_FT2;
  const dead: Particle[] = [
    { w0: fm.load1h * k, sav: fm.sav1h, m: m.d1 },
    { w0: fm.load10h * k, sav: 109, m: m.d10 },
    { w0: fm.load100h * k, sav: 30, m: m.d100 },
  ].filter((p) => p.w0 > 0);
  const live: Particle[] = [
    { w0: fm.loadLiveHerb * k, sav: fm.savLiveHerb, m: m.liveHerb },
    { w0: fm.loadLiveWoody * k, sav: fm.savLiveWoody, m: m.liveWoody },
  ].filter((p) => p.w0 > 0);

  const surf = (p: Particle) => (p.sav * p.w0) / RHO_P;
  const aDead = dead.reduce((s, p) => s + surf(p), 0);
  const aLive = live.reduce((s, p) => s + surf(p), 0);
  const aTot = aDead + aLive;
  const fDead = aDead / aTot, fLive = aLive / aTot;

  // within-category weights f_ij, and Albini size-class weights g_ij for net load
  const weights = (ps: Particle[], aCat: number) => {
    const f = ps.map((p) => (aCat > 0 ? surf(p) / aCat : 0));
    const binSum = new Map<number, number>();
    ps.forEach((p, i) => binSum.set(sizeBin(p.sav), (binSum.get(sizeBin(p.sav)) ?? 0) + f[i]));
    const g = ps.map((p) => binSum.get(sizeBin(p.sav))!);
    return { f, g };
  };
  const wd = weights(dead, aDead), wl = weights(live, aLive);

  const wnDead = dead.reduce((s, p, i) => s + wd.g[i] * p.w0 * (1 - S_T), 0);
  const wnLive = live.reduce((s, p, i) => s + wl.g[i] * p.w0 * (1 - S_T), 0);
  const savDead = dead.reduce((s, p, i) => s + wd.f[i] * p.sav, 0);
  const savLive = live.reduce((s, p, i) => s + wl.f[i] * p.sav, 0);
  const mfDead = dead.reduce((s, p, i) => s + wd.f[i] * p.m, 0);
  const mfLive = live.reduce((s, p, i) => s + wl.f[i] * p.m, 0);
  const sigma = fDead * savDead + fLive * savLive;

  const w0Tot = [...dead, ...live].reduce((s, p) => s + p.w0, 0);
  const rhoB = w0Tot / fm.depth;
  const beta = rhoB / RHO_P;
  const betaOp = 3.348 * Math.pow(sigma, -0.8189);
  const ratio = beta / betaOp;

  const gammaMax = Math.pow(sigma, 1.5) / (495 + 0.0594 * Math.pow(sigma, 1.5));
  const A = 133 * Math.pow(sigma, -0.7913);
  const gamma = gammaMax * Math.pow(ratio, A) * Math.exp(A * (1 - ratio));

  const etaS = Math.min(1, 0.174 * Math.pow(S_E, -0.19));
  const mxDead = fm.mxDead / 100;
  let mxLive = mxDead;
  if (live.length) {
    const fineDead = dead.reduce((s, p) => s + p.w0 * Math.exp(-138 / p.sav), 0);
    const fineLive = live.reduce((s, p) => s + p.w0 * Math.exp(-500 / p.sav), 0);
    const mfFineDead = dead.reduce((s, p) => s + p.w0 * Math.exp(-138 / p.sav) * p.m, 0) / fineDead;
    const W = fineDead / fineLive;
    mxLive = Math.max(mxDead, 2.9 * W * (1 - mfFineDead / mxDead) - 0.226);
  }

  const ir = gamma * HEAT * etaS * (wnDead * moistureDamping(mfDead, mxDead) + wnLive * moistureDamping(mfLive, mxLive));
  const xi = Math.exp((0.792 + 0.681 * Math.sqrt(sigma)) * (beta + 0.1)) / (192 + 0.2595 * sigma);
  const qig = (p: Particle) => Math.exp(-138 / p.sav) * (250 + 1116 * p.m);
  const heatSink = rhoB * (
    fDead * dead.reduce((s, p, i) => s + wd.f[i] * qig(p), 0) +
    fLive * live.reduce((s, p, i) => s + wl.f[i] * qig(p), 0)
  );
  const r0 = heatSink > 0 ? (ir * xi) / heatSink : 0;

  return {
    r0, ir, sigma, beta, betaOp,
    C: 7.47 * Math.exp(-0.133 * Math.pow(sigma, 0.55)),
    B: 0.02526 * Math.pow(sigma, 0.54),
    E: 0.715 * Math.exp(-3.59e-4 * sigma),
  };
}

export interface SpreadResult {
  /** head (maximum) rate of spread, ft/min */
  rosMax: number;
  /** direction of maximum spread, radians clockwise from north (direction the fire moves toward) */
  heading: number;
  /** eccentricity of the elliptical fire shape (0 = circle) */
  ecc: number;
  /** effective midflame wind speed, mi/h */
  effWindMph: number;
  /** Byram fireline intensity at the head, Btu/ft/s */
  intensity: number;
  /** flame length at the head, ft */
  flameFt: number;
}

/**
 * Combines wind and slope as vectors (Rothermel 1972; Albini 1976; BehavePlus),
 * then gives the fire an elliptical shape from the effective wind speed (Anderson 1983,
 * as used by BehavePlus via Rothermel 1991).
 *
 * @param midflameFtMin midflame wind speed, ft/min
 * @param windToRad direction the wind blows toward, radians clockwise from north
 * @param tanSlope slope steepness as rise/run
 * @param upslopeRad upslope direction, radians clockwise from north
 */
export function spread(fb: FuelBedResult, midflameFtMin: number, windToRad: number, tanSlope: number, upslopeRad: number): SpreadResult {
  if (fb.r0 <= 0) return { rosMax: 0, heading: 0, ecc: 0, effWindMph: 0, intensity: 0, flameFt: 0 };
  const ratio = fb.beta / fb.betaOp;
  // Rothermel's wind limit: no further increase above 0.9 * reaction intensity (ft/min)
  const u = Math.min(midflameFtMin, 0.9 * fb.ir);
  const phiW = u > 0 ? fb.C * Math.pow(u, fb.B) * Math.pow(ratio, -fb.E) : 0;
  const phiS = 5.275 * Math.pow(fb.beta, -0.3) * tanSlope * tanSlope;

  const vx = phiW * Math.sin(windToRad) + phiS * Math.sin(upslopeRad);
  const vy = phiW * Math.cos(windToRad) + phiS * Math.cos(upslopeRad);
  const phiE = Math.hypot(vx, vy);
  const heading = phiE > 0 ? Math.atan2(vx, vy) : windToRad;
  const rosMax = fb.r0 * (1 + phiE);

  const effFtMin = phiE > 0 ? Math.pow((phiE * Math.pow(ratio, fb.E)) / fb.C, 1 / fb.B) : 0;
  const effWindMph = effFtMin / 88;
  const lb = Math.min(8, Math.max(1, 0.936 * Math.exp(0.2566 * effWindMph) + 0.461 * Math.exp(-0.1548 * effWindMph) - 0.397));
  const ecc = Math.sqrt(lb * lb - 1) / lb;

  const residenceMin = 384 / fb.sigma;
  const intensity = (fb.ir * residenceMin * rosMax) / 60;
  const flameFt = 0.45 * Math.pow(intensity, 0.46);
  return { rosMax, heading, ecc, effWindMph, intensity, flameFt };
}

/** Rate of spread in an arbitrary direction from an elliptical fire (ft/min or any unit of rosMax). */
export function rosInDirection(rosMax: number, heading: number, ecc: number, dirRad: number) {
  return (rosMax * (1 - ecc)) / (1 - ecc * Math.cos(dirRad - heading));
}

/**
 * Equilibrium moisture content of fine dead fuel (Simard 1968, used in NFDRS).
 * Returns a fraction. tempF in °F, rh in percent.
 */
export function equilibriumMoisture(tempF: number, rh: number) {
  let emc: number;
  if (rh < 10) emc = 0.03229 + 0.281073 * rh - 0.000578 * rh * tempF;
  else if (rh < 50) emc = 2.22749 + 0.160107 * rh - 0.01478 * tempF;
  else emc = 21.0606 + 0.005565 * rh * rh - 0.00035 * rh * tempF - 0.483199 * rh;
  return Math.max(1, emc) / 100;
}
