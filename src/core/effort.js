/**
 * Metabolic cost of human walking as a function of gradient.
 *
 * Source: Minetti, Moia, Roi, Susta & Ferretti (2002), "Energy cost of walking
 * and running at extreme uphill and downhill slopes", J. Appl. Physiol. 93(3),
 * 1039-1046. The polynomial is the commonly used fit to their treadmill data
 * (gradients -0.45 .. +0.45). It reproduces the paper's reported endpoints to
 * within ~4% (paper: 17.33 at +0.45 and 3.46 at -0.45; fit: 17.60 and 3.61).
 *
 * This is an Earth-gravity, unsuited, treadmill-derived model. Here it is only
 * a physically motivated way to rank routes (uphill is expensive, gentle
 * downhill is cheap, steep downhill is costly again). Outputs are labelled
 * "effort", never as Mars or spacesuit consumption.
 */
export const GRADE_LIMIT = 0.45;

/** Cost per metre travelled, J / (kg * m), for gradient i = rise / run. */
export function walkingCost(i) {
  const i2 = i * i;
  return 280.5 * i2 * i2 * i - 58.7 * i2 * i2 - 76.8 * i2 * i + 51.9 * i2 + 19.6 * i + 2.5;
}

/** Smallest value of walkingCost over [-limit, +limit]; used for the A* heuristic. */
export function minWalkingCost(limit = GRADE_LIMIT) {
  let m = Infinity;
  for (let i = -limit; i <= limit + 1e-9; i += 0.001) m = Math.min(m, walkingCost(i));
  return m;
}
