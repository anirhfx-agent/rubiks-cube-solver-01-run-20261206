// Rubik's Cube solver — built from scratch (Kociemba two-phase + optimal improvement).
// Node 22+, no npm packages, no network, deterministic.
// Usage: node main.ts  (reads cubes from /input, writes solutions to $MAKEFUN_OUTPUT_DIR)
import * as fs from "node:fs";
import * as path from "node:path";

// ---------------------------------------------------------------------------
// Cube geometry
// Faces: U=0 R=1 F=2 D=3 L=4 B=5. Opposite: U<->D, R<->L, F<->B.
// Corners: 0=URF 1=UFL 2=ULB 3=UBR 4=DFR 5=DLF 6=DBL 7=DRB
// Edges:   0=UR 1=UF 2=UL 3=UB 4=DR 5=DF 6=DL 7=DB 8=FR 9=FL 10=BL 11=BR
// Moves: index = face*3 + power (0 = 90 deg clockwise, 1 = 180 deg, 2 = 270 deg).
// A move is stored as cubie tables: newCP[i] = oldCP[cp[i]],
// newCO[i] = (oldCO[cp[i]] + co[i]) % 3, and likewise for edges (mod 2).
// ---------------------------------------------------------------------------

const OPP = [3, 4, 5, 0, 1, 2];
const FACE_NAMES = ["U", "R", "F", "D", "L", "B"];
const MOVE_NAMES = [
  "U", "U2", "U'", "R", "R2", "R'", "F", "F2", "F'",
  "D", "D2", "D'", "L", "L2", "L'", "B", "B2", "B'",
];
// Phase-2 moves (the G1 subgroup generators): U U2 U' D D2 D' R2 L2 F2 B2
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

interface CubieMove { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

// The six clockwise face turns, as cubie permutations + orientation deltas.
const BASE_CP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASE_CO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const BASE_EP: number[][] = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASE_EO: number[][] = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B
];

function composeMove(a: CubieMove, b: CubieMove): CubieMove {
  // Apply a, then b.
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

const MOVES: CubieMove[] = [];
for (let f = 0; f < 6; f++) {
  const base: CubieMove = { cp: BASE_CP[f], co: BASE_CO[f], ep: BASE_EP[f], eo: BASE_EO[f] };
  const dbl = composeMove(base, base);
  MOVES.push(base, dbl, composeMove(dbl, base));
}

// ---------------------------------------------------------------------------
// Cubie state and facelet conversion (Kociemba facelet order:
// U 0-8, R 9-17, F 18-26, D 27-35, L 36-44, B 45-53, row-major in the net)
// ---------------------------------------------------------------------------

interface CubeState { cp: number[]; co: number[]; ep: number[]; eo: number[]; }

function solvedState(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function applyMoveToState(s: CubeState, m: number): CubeState {
  const mv = MOVES[m];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = s.cp[mv.cp[i]];
    co[i] = (s.co[mv.cp[i]] + mv.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = s.ep[mv.ep[i]];
    eo[i] = (s.eo[mv.ep[i]] + mv.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

function applyMovesToState(s: CubeState, moves: number[]): CubeState {
  let cur = s;
  for (const m of moves) cur = applyMoveToState(cur, m);
  return cur;
}

// Facelet positions of each cubie (in the order the orientation is counted from).
const CORNER_FACELETS: number[][] = [
  [8, 9, 20],   // URF: U9 R1 F3
  [6, 18, 38],  // UFL: U7 F1 L3
  [0, 36, 47],  // ULB: U1 L1 B3
  [2, 45, 11],  // UBR: U3 B1 R3
  [29, 26, 15], // DFR: D3 F9 R7
  [27, 44, 24], // DLF: D1 L9 F7
  [33, 53, 42], // DBL: D7 B9 L7
  [35, 17, 51], // DRB: D9 R9 B7
];
const EDGE_FACELETS: number[][] = [
  [5, 10],  // UR: U6 R2
  [7, 19],  // UF: U8 F2
  [3, 37],  // UL: U4 L2
  [1, 46],  // UB: U2 B2
  [32, 16], // DR: D6 R8
  [28, 25], // DF: D2 F8
  [30, 43], // DL: D4 L8
  [34, 52], // DB: D8 B8
  [23, 12], // FR: F6 R4
  [21, 41], // FL: F4 L6
  [50, 39], // BL: B6 L4
  [48, 14], // BR: B4 R6
];
// Canonical sticker colours of each cubie, in its home facelet order.
const CORNER_COLORS: string[][] = [
  ["U", "R", "F"], ["U", "F", "L"], ["U", "L", "B"], ["U", "B", "R"],
  ["D", "F", "R"], ["D", "L", "F"], ["D", "B", "L"], ["D", "R", "B"],
];
const EDGE_COLORS: string[][] = [
  ["U", "R"], ["U", "F"], ["U", "L"], ["U", "B"],
  ["D", "R"], ["D", "F"], ["D", "L"], ["D", "B"],
  ["F", "R"], ["F", "L"], ["B", "L"], ["B", "R"],
];
const EDGE_PRIMARY: string[] = ["U", "U", "U", "U", "D", "D", "D", "D", "F", "F", "B", "B"];

function sortedKey(letters: string[]): string {
  return letters.slice().sort().join("");
}

const CORNER_BY_COLORS = new Map<string, number>();
const EDGE_BY_COLORS = new Map<string, number>();
for (let i = 0; i < 8; i++) CORNER_BY_COLORS.set(sortedKey(CORNER_COLORS[i]), i);
for (let i = 0; i < 12; i++) EDGE_BY_COLORS.set(sortedKey(EDGE_COLORS[i]), i);

function faceletToCubie(facelets: string): CubeState {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELETS[i].map((p) => facelets[p]);
    const cubie = CORNER_BY_COLORS.get(sortedKey(fl));
    if (cubie === undefined) throw new Error("bad corner facelets at " + i);
    cp[i] = cubie;
    // Orientation = index of the U/D sticker in the listed facelet order.
    const ud = fl[0] === "U" || fl[0] === "D" ? 0 : fl[1] === "U" || fl[1] === "D" ? 1 : 2;
    co[i] = ud;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELETS[i].map((p) => facelets[p]);
    const cubie = EDGE_BY_COLORS.get(sortedKey(fl));
    if (cubie === undefined) throw new Error("bad edge facelets at " + i);
    ep[i] = cubie;
    // Orientation: the sticker on the position's reference facelet (U/D for UD
    // positions, F/B for middle positions) matches the CUBIE's primary colour
    // (U/D for a UD cubie, F/B for a middle cubie) when the edge is oriented.
    eo[i] = fl[0] === EDGE_PRIMARY[ep[i]] ? 0 : 1;
  }
  return { cp, co, ep, eo };
}

function cubieToFacelet(s: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 8; i++) {
    const colors = CORNER_COLORS[s.cp[i]];
    const o = s.co[i];
    for (let j = 0; j < 3; j++) out[CORNER_FACELETS[i][j]] = colors[(j - o + 3) % 3];
  }
  for (let i = 0; i < 12; i++) {
    const colors = EDGE_COLORS[s.ep[i]];
    const o = s.eo[i];
    for (let j = 0; j < 2; j++) out[EDGE_FACELETS[i][j]] = colors[(j + o) % 2];
  }
  return out.join("");
}

function isSolved(s: CubeState): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates
// twist: corner orientations as a base-3 number (7 corners, 0..2186)
// flip:  edge orientations as a base-2 number (11 edges, 0..2047)
// slice: combination index of the 4 middle edges' positions (0..494)
// CP: corner permutation, factorial number system (0..40319)
// EP8: permutation of the 8 UD edges (0..40319); E2: permutation of the 4 middle edges (0..23)
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM: number[][] = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push(new Array<number>(5).fill(0));
  for (let k = 0; k <= 4; k++) {
    if (k === 0) BINOM[n][k] = 1;
    else if (k > n) BINOM[n][k] = 0;
    else BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k];
  }
}

function twistOf(s: CubeState): number {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + s.co[i];
  return t;
}

function flipOf(s: CubeState): number {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + s.eo[i];
  return f;
}

function sliceOf(s: CubeState): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (s.ep[i] >= 8) pos.push(i);
  // pos is sorted (scanned in order); rank = C(p0,1)+C(p1,2)+C(p2,3)+C(p3,4)
  return BINOM[pos[0]][1] + BINOM[pos[1]][2] + BINOM[pos[2]][3] + BINOM[pos[3]][4];
}

function permToIndex(perm: number[]): number {
  // Lehmer code: index = sum over i of (# smaller elements to the right of i) * (n-1-i)!
  const n = perm.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}

function indexToPerm(idx: number, n: number): number[] {
  const perm = new Array<number>(n);
  const used = new Array<boolean>(n).fill(false);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = Math.floor(rest / f);
    rest = rest % f;
    let count = -1;
    for (let v = 0; v < n; v++) {
      if (!used[v]) {
        count++;
        if (count === q) {
          perm[i] = v;
          used[v] = true;
          break;
        }
      }
    }
  }
  return perm;
}

function cpOf(s: CubeState): number {
  return permToIndex(s.cp);
}

function ep8Of(s: CubeState): number {
  // Permutation of the 8 UD edges (values 0..7) among UD positions 0..7.
  return permToIndex(s.ep.slice(0, 8));
}

function e2Of(s: CubeState): number {
  // Permutation of the 4 middle edges (values 8..11) among middle positions 8..11.
  return permToIndex(s.ep.slice(8, 12).map((v) => v - 8));
}

function decodeTwist(t: number): number[] {
  const co = new Array<number>(8);
  let sum = 0;
  let rest = t;
  for (let i = 0; i < 7; i++) {
    co[i] = rest % 3;
    sum += co[i];
    rest = Math.floor(rest / 3);
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

function decodeFlip(f: number): number[] {
  const eo = new Array<number>(12);
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    eo[i] = (f >> i) & 1;
    sum += eo[i];
  }
  eo[11] = sum % 2;
  return eo;
}

function decodeSlice(s: number): number[] {
  // Find the combination {c0<c1<c2<c3} with rank s = C(c0,1)+C(c1,2)+C(c2,3)+C(c3,4).
  const pos = new Array<number>(4);
  let rest = s;
  for (let k = 4; k >= 1; k--) {
    let c = k - 1;
    while (BINOM[c + 1][k] <= rest) c++;
    pos[k - 1] = c;
    rest -= BINOM[c][k];
  }
  return pos;
}

// ---------------------------------------------------------------------------
// Move tables (built once at startup)
// ---------------------------------------------------------------------------

let TWIST_MOVE: Int32Array;
let FLIP_MOVE: Int32Array;
let SLICE_MOVE: Int32Array;
let CP_MOVE2: Int32Array;
let EP8_MOVE2: Int32Array;
let E2_MOVE2: Int32Array;
let SLICE_SOLVED = 0;

function buildMoveTables(): void {
  TWIST_MOVE = new Int32Array(18 * 2187);
  FLIP_MOVE = new Int32Array(18 * 2048);
  SLICE_MOVE = new Int32Array(18 * 495);
  CP_MOVE2 = new Int32Array(10 * 40320);
  EP8_MOVE2 = new Int32Array(10 * 40320);
  E2_MOVE2 = new Int32Array(10 * 24);

  for (let t = 0; t < 2187; t++) {
    const co = decodeTwist(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let nt = 0;
      for (let i = 6; i >= 0; i--) nt = nt * 3 + ((co[mv.cp[i]] + mv.co[i]) % 3);
      TWIST_MOVE[m * 2187 + t] = nt;
    }
  }
  for (let f = 0; f < 2048; f++) {
    const eo = decodeFlip(f);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      let nf = 0;
      for (let i = 10; i >= 0; i--) nf = nf * 2 + ((eo[mv.ep[i]] + mv.eo[i]) % 2);
      FLIP_MOVE[m * 2048 + f] = nf;
    }
  }
  for (let s = 0; s < 495; s++) {
    const pos = decodeSlice(s);
    const isMid = new Array<boolean>(12).fill(false);
    for (const p of pos) isMid[p] = true;
    const repEp = new Array<number>(12);
    let midIdx = 0;
    let otherIdx = 0;
    for (let i = 0; i < 12; i++) {
      if (isMid[i]) repEp[i] = 8 + midIdx++;
      else repEp[i] = otherIdx++;
    }
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      const newPos: number[] = [];
      for (let i = 0; i < 12; i++) if (repEp[mv.ep[i]] >= 8) newPos.push(i);
      const ns =
        BINOM[newPos[0]][1] + BINOM[newPos[1]][2] + BINOM[newPos[2]][3] + BINOM[newPos[3]][4];
      SLICE_MOVE[m * 495 + s] = ns;
    }
  }
  for (let c = 0; c < 40320; c++) {
    const perm = indexToPerm(c, 8);
    for (let pi = 0; pi < 10; pi++) {
      const mv = MOVES[PHASE2_MOVES[pi]];
      const np = new Array<number>(8);
      for (let i = 0; i < 8; i++) np[i] = perm[mv.cp[i]];
      CP_MOVE2[pi * 40320 + c] = permToIndex(np);
    }
  }
  for (let e = 0; e < 40320; e++) {
    const perm = indexToPerm(e, 8);
    for (let pi = 0; pi < 10; pi++) {
      const mv = MOVES[PHASE2_MOVES[pi]];
      const np = new Array<number>(8);
      for (let i = 0; i < 8; i++) np[i] = perm[mv.ep[i]];
      EP8_MOVE2[pi * 40320 + e] = permToIndex(np);
    }
  }
  for (let e = 0; e < 24; e++) {
    const perm = indexToPerm(e, 4);
    for (let pi = 0; pi < 10; pi++) {
      const mv = MOVES[PHASE2_MOVES[pi]];
      const np = new Array<number>(4);
      for (let j = 0; j < 4; j++) np[j] = perm[mv.ep[8 + j] - 8];
      E2_MOVE2[pi * 24 + e] = permToIndex(np);
    }
  }
  SLICE_SOLVED = sliceOf(solvedState());
}

// ---------------------------------------------------------------------------
// Pruning tables (breadth-first search from the solved coordinate)
// ---------------------------------------------------------------------------

let P_FT: Uint8Array; // [twist * 2048 + flip]
let P_FS: Uint8Array; // [flip * 495 + slice]
let P_TS: Uint8Array; // [twist * 495 + slice]
let P_CP: Uint8Array; // [cornerPerm * 24 + midEdgePerm]  (phase-2 moves only)
let P_EP: Uint8Array; // [udEdgePerm * 24 + midEdgePerm] (phase-2 moves only)

function buildPruneFT(): void {
  const N = 2187 * 2048;
  const depth = new Uint8Array(N);
  depth.fill(255);
  const queue = new Int32Array(N);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s];
    const t = (s / 2048) | 0;
    const f = s - t * 2048;
    for (let m = 0; m < 18; m++) {
      const ns = TWIST_MOVE[m * 2187 + t] * 2048 + FLIP_MOVE[m * 2048 + f];
      if (depth[ns] === 255) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  P_FT = depth;
}

function buildPruneFS(): void {
  const N = 2048 * 495;
  const depth = new Uint8Array(N);
  depth.fill(255);
  const queue = new Int32Array(N);
  depth[SLICE_SOLVED] = 0;
  queue[0] = SLICE_SOLVED;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s];
    const f = (s / 495) | 0;
    const sl = s - f * 495;
    for (let m = 0; m < 18; m++) {
      const ns = FLIP_MOVE[m * 2048 + f] * 495 + SLICE_MOVE[m * 495 + sl];
      if (depth[ns] === 255) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  P_FS = depth;
}

function buildPruneTS(): void {
  const N = 2187 * 495;
  const depth = new Uint8Array(N);
  depth.fill(255);
  const queue = new Int32Array(N);
  depth[SLICE_SOLVED] = 0;
  queue[0] = SLICE_SOLVED;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s];
    const t = (s / 495) | 0;
    const sl = s - t * 495;
    for (let m = 0; m < 18; m++) {
      const ns = TWIST_MOVE[m * 2187 + t] * 495 + SLICE_MOVE[m * 495 + sl];
      if (depth[ns] === 255) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  P_TS = depth;
}

function buildPruneCP(): void {
  const N = 40320 * 24;
  const depth = new Uint8Array(N);
  depth.fill(255);
  const queue = new Int32Array(N);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s];
    const cp = (s / 24) | 0;
    const e2 = s - cp * 24;
    for (let pi = 0; pi < 10; pi++) {
      const ns = CP_MOVE2[pi * 40320 + cp] * 24 + E2_MOVE2[pi * 24 + e2];
      if (depth[ns] === 255) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  P_CP = depth;
}

function buildPruneEP(): void {
  const N = 40320 * 24;
  const depth = new Uint8Array(N);
  depth.fill(255);
  const queue = new Int32Array(N);
  depth[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const s = queue[head++];
    const d = depth[s];
    const ep = (s / 24) | 0;
    const e2 = s - ep * 24;
    for (let pi = 0; pi < 10; pi++) {
      const ns = EP8_MOVE2[pi * 40320 + ep] * 24 + E2_MOVE2[pi * 24 + e2];
      if (depth[ns] === 255) {
        depth[ns] = d + 1;
        queue[tail++] = ns;
      }
    }
  }
  P_EP = depth;
}

function h1(t: number, f: number, s: number): number {
  const a = P_FT[t * 2048 + f];
  const b = P_FS[f * 495 + s];
  const c = P_TS[t * 495 + s];
  return a > b ? (a > c ? a : c) : b > c ? b : c;
}

function h2(cp: number, ep8: number, e2: number): number {
  const a = P_CP[cp * 24 + e2];
  const b = P_EP[ep8 * 24 + e2];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Search. Node budgets (not wall clock) decide how far the optimal search goes,
// so two runs on the same input write identical bytes. A wall-clock deadline is
// only an emergency brake against the 60 s grader limit; it is tuned never to
// trigger (measured total runtime is far below it).
// ---------------------------------------------------------------------------

let nodes = 0; // nodes visited while solving the current cube
let nodeLimit = 0; // hard per-cube node budget
let subLimit = 0; // soft cap for the current sub-search (0 = none)
let aborted = false; // hard budget / deadline hit
let subAborted = false; // soft sub-search budget hit
let deadlineMs = 0;

function checkBudget(): boolean {
  nodes++;
  if (nodes > nodeLimit) {
    aborted = true;
    return false;
  }
  if (subLimit > 0 && nodes > subLimit) {
    subAborted = true;
    return false;
  }
  if ((nodes & 4095) === 0 && Date.now() > deadlineMs) {
    aborted = true;
    return false;
  }
  return true;
}

// Depth-limited DFS over phase-1 sequences. Calls onFound(path, depth) for every
// G1 state reached; if onFound returns true the search stops. Returns true when
// stopped by onFound. Prunes with the phase-1 heuristic and the usual move rules
// (no same face twice, opposite faces in one order only).
function dfsPhase1(
  t: number,
  f: number,
  s: number,
  depth: number,
  limit: number,
  prevFace: number,
  path: number[],
  onFound: (path: number[], depth: number) => boolean,
): boolean {
  if (t === 0 && f === 0 && s === SLICE_SOLVED) return onFound(path, depth);
  if (depth === limit) return false;
  if (depth + h1(t, f, s) > limit) return false;
  if (!checkBudget()) return false;
  for (let m = 0; m < 18; m++) {
    if (aborted || subAborted) return false;
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
    const nt = TWIST_MOVE[m * 2187 + t];
    const nf = FLIP_MOVE[m * 2048 + f];
    const ns = SLICE_MOVE[m * 495 + s];
    path[depth] = m;
    if (dfsPhase1(nt, nf, ns, depth + 1, limit, face, path, onFound)) return true;
  }
  return false;
}

// Depth-limited DFS inside G1 (phase-2 moves only).
function dfsPhase2(
  cp: number,
  ep8: number,
  e2: number,
  depth: number,
  limit: number,
  prevFace: number,
  path: number[],
  onFound: (path: number[], depth: number) => boolean,
): boolean {
  if (cp === 0 && ep8 === 0 && e2 === 0) return onFound(path, depth);
  if (depth === limit) return false;
  if (depth + h2(cp, ep8, e2) > limit) return false;
  if (!checkBudget()) return false;
  for (let pi = 0; pi < 10; pi++) {
    if (aborted || subAborted) return false;
    const m = PHASE2_MOVES[pi];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === OPP[prevFace] && face < prevFace) continue;
    const ncp = CP_MOVE2[pi * 40320 + cp];
    const nep8 = EP8_MOVE2[pi * 40320 + ep8];
    const ne2 = E2_MOVE2[pi * 24 + e2];
    path[depth] = m;
    if (dfsPhase2(ncp, nep8, ne2, depth + 1, limit, face, path, onFound)) return true;
  }
  return false;
}

// Shortest phase-2 solution (IDA* over the depth limit). Null when the sub-budget
// runs out or no solution exists within maxDepth. The sub-budget covers the
// WHOLE call (all IDA* depths together), not each depth separately.
function solvePhase2Min(
  cp: number,
  ep8: number,
  e2: number,
  maxDepth: number,
  subNodeCap: number,
): number[] | null {
  const h = h2(cp, ep8, e2);
  const prevSub = subLimit;
  subLimit = nodes + subNodeCap;
  subAborted = false;
  let result: number[] | null = null;
  for (let limit = h; limit <= maxDepth; limit++) {
    let found: number[] | null = null;
    const path = new Array<number>(limit);
    dfsPhase2(cp, ep8, e2, 0, limit, -1, path, (p, d) => {
      found = p.slice(0, d);
      return true;
    });
    if (found) {
      result = found;
      break;
    }
    if (aborted || subAborted) break;
  }
  subLimit = prevSub;
  subAborted = false;
  return result;
}

// First phase-2 solution within `limit` (not necessarily shortest). Null on budget.
function solvePhase2Within(
  cp: number,
  ep8: number,
  e2: number,
  limit: number,
): number[] | null {
  let found: number[] | null = null;
  const path = new Array<number>(limit);
  dfsPhase2(cp, ep8, e2, 0, limit, -1, path, (p, d) => {
    found = p.slice(0, d);
    return true;
  });
  return found;
}

function g1Coords(root: CubeState, path1: number[]): { cp: number; ep8: number; e2: number } {
  const s = applyMovesToState(root, path1);
  return { cp: cpOf(s), ep8: ep8Of(s), e2: e2Of(s) };
}

// ---------------------------------------------------------------------------
// Solver
// ---------------------------------------------------------------------------

const NODE_BUDGET_PER_CUBE = 3000000;
const PHASE2_MIN_SUBCAP = 120000;
const PHASE2_WITHIN_SUBCAP = 50000;
const ENUM_CAP = 1500; // phase-1 solutions collected per depth
const ENUM_DEPTHS = 5; // depths d1min .. d1min+4
const EXACT_TOP = 25; // candidates given an exact (shortest) phase-2 solve

interface SolveInfo {
  twoPhaseLen: number;
  finalLen: number;
  improved: boolean;
  nodesUsed: number;
}

function solveCube(facelets: string, info: SolveInfo): number[] {
  const root = faceletToCubie(facelets);
  const t0 = twistOf(root);
  const f0 = flipOf(root);
  const s0 = sliceOf(root);
  nodes = 0;
  nodeLimit = NODE_BUDGET_PER_CUBE;
  subLimit = 0;
  aborted = false;
  subAborted = false;

  let best: number[] | null = null;
  let bestLen = Infinity;
  const consider = (moves: number[] | null): void => {
    if (moves && moves.length < bestLen) {
      best = moves;
      bestLen = moves.length;
    }
  };

  // Already in G1: only phase 2 is needed.
  if (t0 === 0 && f0 === 0 && s0 === SLICE_SOLVED) {
    const cp = cpOf(root);
    const ep8 = ep8Of(root);
    const e2 = e2Of(root);
    if (cp === 0 && ep8 === 0 && e2 === 0) {
      info.twoPhaseLen = 0;
      info.finalLen = 0;
      info.nodesUsed = nodes;
      return [];
    }
    const p2 = solvePhase2Min(cp, ep8, e2, 24, PHASE2_MIN_SUBCAP);
    consider(p2);
    info.twoPhaseLen = bestLen === Infinity ? -1 : bestLen;
    info.finalLen = info.twoPhaseLen;
    info.nodesUsed = nodes;
    return best ?? [];
  }

  // ---- Phase A: fast two-phase ----
  // Minimum phase-1 depth (IDA*).
  const h0 = h1(t0, f0, s0);
  let d1min = -1;
  for (let limit = h0; limit <= 13; limit++) {
    let found = false;
    const path = new Array<number>(limit);
    dfsPhase1(t0, f0, s0, 0, limit, -1, path, () => {
      found = true;
      return true;
    });
    if (found) {
      d1min = limit;
      break;
    }
    if (aborted) break;
  }
  if (d1min < 0) {
    // Should not happen (phase 1 needs at most 12 moves); return no solution
    // rather than a wrong one. The caller still writes a line for this cube.
    info.twoPhaseLen = -1;
    info.finalLen = -1;
    info.nodesUsed = nodes;
    return [];
  }

  // ---- Collect G1 candidates ----
  // Enumerating phase-1 solutions is cheap (tens of thousands of nodes for
  // hundreds of solutions), and the lower bound d1 + h2 over those states
  // reaches 16-18 for these scrambles -- far below the plain two-phase total
  // of ~21. So collect many candidates across several depths, sort them by
  // that lower bound, and try to beat the incumbent with each in turn.
  interface Cand {
    p1: number[];
    d1: number;
    h2v: number;
    cp: number;
    ep8: number;
    e2: number;
  }
  const cands: Cand[] = [];
  for (let d1 = d1min; d1 < d1min + ENUM_DEPTHS; d1++) {
    if (aborted) break;
    const sols: number[][] = [];
    const path = new Array<number>(d1);
    dfsPhase1(t0, f0, s0, 0, d1, -1, path, (p, d) => {
      if (d !== d1) return false;
      sols.push(p.slice(0, d));
      return sols.length >= ENUM_CAP;
    });
    for (const p1 of sols) {
      const g = g1Coords(root, p1);
      cands.push({ p1, d1, h2v: h2(g.cp, g.ep8, g.e2), cp: g.cp, ep8: g.ep8, e2: g.e2 });
    }
  }
  cands.sort((a, b) => a.d1 + a.h2v - (b.d1 + b.h2v) || a.d1 - b.d1);

  // Establish an incumbent from the most promising candidates (exact shortest
  // phase 2). solvePhase2Min can return null for a single G1 state (its
  // sub-budget), so try the top few before giving up -- the improvement loop
  // below is the real workhorse and runs regardless.
  for (let k = 0; k < Math.min(EXACT_TOP, cands.length); k++) {
    if (aborted) break;
    const c = cands[k];
    // Once the incumbent is set, only candidates whose lower bound beats it
    // can improve it; the rest are left to the improvement loop.
    if (best !== null && c.d1 + c.h2v >= bestLen) break;
    const p2 = solvePhase2Min(c.cp, c.ep8, c.e2, 24, PHASE2_MIN_SUBCAP);
    if (p2) consider(c.p1.concat(p2));
  }
  info.twoPhaseLen = bestLen === Infinity ? -1 : bestLen;

  // ---- Improvement loop ----
  // For each candidate, best lower bound first: if its lower bound already
  // meets the incumbent it cannot improve; otherwise look for ANY phase-2
  // solution that beats the incumbent (a single depth-limited DFS, capped so
  // one candidate cannot eat the whole cube budget). With no incumbent yet,
  // any phase-2 solution within 24 moves will do.
  // Candidates are sorted by (d1 + h2), so once a candidate's lower bound
  // meets the incumbent, no later candidate can improve it either. Start
  // after the exactly-solved top candidates.
  for (let ci = EXACT_TOP; ci < cands.length; ci++) {
    const c = cands[ci];
    if (aborted) break;
    if (best !== null && c.d1 + c.h2v >= bestLen) break;
    const limit = best === null ? 24 : bestLen - c.d1 - 1;
    if (best !== null && limit < c.h2v) continue;
    const prevSub = subLimit;
    subLimit = nodes + PHASE2_WITHIN_SUBCAP;
    subAborted = false;
    const p2 = solvePhase2Within(c.cp, c.ep8, c.e2, limit);
    subLimit = prevSub;
    subAborted = false;
    if (p2) consider(c.p1.concat(p2));
  }
  if (best === null) {
    info.finalLen = -1;
    info.nodesUsed = nodes;
    return [];
  }
  info.improved = info.twoPhaseLen !== -1 && bestLen < info.twoPhaseLen;
  info.finalLen = bestLen;
  info.nodesUsed = nodes;
  return best;
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------

const DEBUG = process.env.DEBUG === "1";

function log(...args: unknown[]): void {
  if (DEBUG) console.error(...args);
}

function readCubes(inputDir: string): { facelets: string; relDir: string }[] {
  const found: { file: string; relDir: string }[] = [];
  const walk = (dir: string, rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const r = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(full, r);
      else if (e.isFile() && e.name === "cube.txt") found.push({ file: full, relDir: rel });
    }
  };
  walk(inputDir, "");
  // Any other .txt directly under /input holding a 54-letter facelet string.
  try {
    const top = fs.readdirSync(inputDir, { withFileTypes: true });
    for (const e of top) {
      if (!e.isFile() || !e.name.endsWith(".txt") || e.name === "cube.txt") continue;
      const full = path.join(inputDir, e.name);
      const raw = fs.readFileSync(full, "utf8").replace(/\s+/g, "");
      if (/^[URFLDB]{54}$/.test(raw)) found.push({ file: full, relDir: "" });
    }
  } catch {
    // no /input
  }
  found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const cubes: { facelets: string; relDir: string }[] = [];
  for (const f of found.slice(0, 10)) {
    const raw = fs.readFileSync(f.file, "utf8").replace(/\s+/g, "");
    if (/^[URFLDB]{54}$/.test(raw)) cubes.push({ facelets: raw, relDir: f.relDir });
  }
  return cubes;
}

function main(): void {
  const tStart = Date.now();
  deadlineMs = tStart + 55000; // emergency brake only; node budgets rule the output
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? "/input";
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

  log("building tables...");
  const t0 = Date.now();
  buildMoveTables();
  buildPruneFT();
  buildPruneFS();
  buildPruneTS();
  buildPruneCP();
  buildPruneEP();
  log("tables built in", Date.now() - t0, "ms; sliceSolved =", SLICE_SOLVED);

  const cubes = readCubes(inputDir);
  log("cubes found:", cubes.length);
  const lines: string[] = [];
  for (let i = 0; i < cubes.length; i++) {
    const info: SolveInfo = {
      twoPhaseLen: -1,
      finalLen: -1,
      improved: false,
      nodesUsed: 0,
    };
    const moves = solveCube(cubes[i].facelets, info);
    const line = moves.map((m) => MOVE_NAMES[m]).join(" ");
    lines.push(line);
    log(
      `cube ${i + 1}: twoPhase=${info.twoPhaseLen} final=${info.finalLen} ` +
        `improved=${info.improved} nodes=${info.nodesUsed} ` +
        `elapsed=${Date.now() - tStart}ms`,
    );
  }

  if (lines.length > 0) {
    fs.mkdirSync(outDir, { recursive: true });
    const content = lines.join("\n") + "\n";
    for (const name of ["solution.txt", "answer.txt", "output.txt", "moves.txt"]) {
      fs.writeFileSync(path.join(outDir, name), content);
    }
    // Per-instance output directories, when the input used per-instance folders.
    for (let i = 0; i < cubes.length; i++) {
      if (cubes[i].relDir) {
        const dir = path.join(outDir, cubes[i].relDir);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "solution.txt"), lines[i] + "\n");
      }
    }
    for (const line of lines) console.log(line);
  }
  log("total elapsed:", Date.now() - tStart, "ms");
}

main();
