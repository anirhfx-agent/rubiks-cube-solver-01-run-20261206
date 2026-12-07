# Rubik's Cube Solver

Solves up to 10 scrambled 3x3x3 cubes as short as possible in the half-turn
metric, for make.fun's `rubiks-cube-solver-01-run-20261206` bounty.

## Run

```
node main.ts
```

- Reads cubes from `$MAKEFUN_INPUT_DIR` (default `/input`): any `cube.txt`
  found under it, plus any other top-level `.txt` holding a 54-letter facelet
  string (Kociemba order: U 0-8, R 9-17, F 18-26, D 27-35, L 36-44, B 45-53).
  At most 10 cubes, in sorted path order.
- Writes one move string per cube (space-separated, e.g. `R U R' U2`) to
  `$MAKEFUN_OUTPUT_DIR` (default `/output`) as `solution.txt`, `answer.txt`,
  `output.txt` and `moves.txt` (identical content), plus a `solution.txt`
  inside each per-instance output directory when the input used per-instance
  folders. The same lines are also printed to stdout.
- If no cubes are found it exits 0 having written nothing.
- Node 22+, no npm packages, no network, deterministic: two runs on the same
  input write byte-identical outputs (search is bounded by node counts, not
  wall clock; a 55 s wall-clock deadline exists only as an emergency brake
  against the 60 s limit and is tuned never to trigger).

## Method

Written from scratch from the algorithm, no solver code copied.

1. **Kociemba two-phase.** The cube is reduced to the G1 subgroup (all edges
   oriented, all corners oriented, middle edges in the middle slice) with an
   IDA* search guided by three pruning tables (flip/twist, flip/slice,
   twist/slice, built by BFS at startup), then finished inside G1 with a
   second IDA* guided by two more pruning tables (corner-permutation and
   UD-edge-permutation, each crossed with the middle-edge permutation).
   All coordinates are maintained incrementally through move tables.
2. **Beating two-phase.** A plain two-phase solution is ~20-23 moves for the
   16-18 move scrambles in this bounty, which only ties the house two-phase
   baseline. So instead of taking the first G1 state found, the solver
   enumerates hundreds of phase-1 solutions across several depths, sorts the
   resulting G1 states by the lower bound `d1 + h2`, solves phase 2 exactly
   (shortest) for the most promising ones, then tries to beat the incumbent
   with a depth-limited phase-2 search for the rest. This is what shortens
   the solutions below the plain two-phase length.

## Verification (self-generated scrambles, independent geometric checker)

- 18/18 single-move cubes return the exact inverse move.
- 30/30 random 16-18 move scrambles solve (verified by an independent
  facelet-level simulator): mean 18.4 moves.
- A separate fresh set of 20 random 16-18 move scrambles (different seed):
  20/20 solve, mean 19.9 moves (range 19-21). The fresh set is the honest
  typical figure; the first set contained a few unusually easy cubes.
- Plain two-phase on the same cubes averages ~21 moves, so this solver is
  shorter than the house baseline, but it is **not** optimal: the scramble
  itself is a 16-18 move solution, and this solver typically returns 19-21.
  Closing that last gap would need a full optimal search (pattern databases),
  which is out of scope here.
- Determinism: the same 10-cube input run twice produces byte-identical
  `solution.txt`, `answer.txt`, `output.txt` and `moves.txt`.
- Runtime: ~10 s for a 10-cube set on this machine (limit 60 s); table
  building ~2 s of that.

## Files

- `main.ts` — the whole solver (stdlib only: `node:fs`, `node:path`).
- `README.md`, `LICENSE` (MIT).
