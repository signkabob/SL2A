/**
 * One-Euro Filter (Casiez, Roussel & Vogel, CHI 2012).
 *
 * A first-order low-pass filter whose cutoff frequency ADAPTS to the signal's
 * speed: heavy smoothing when the hand is nearly still (kills jitter), light
 * smoothing when it moves fast (kills lag). That is exactly what we want for
 * signing: crisp fast movements, steady holds.
 *
 * ---------------------------------------------------------------------------
 * THE MATH, per new sample x_i arriving at time t_i:
 *
 *   1. Time step:              Te = t_i - t_{i-1}               (seconds)
 *
 *   2. Smoothing factor for a given cutoff frequency fc (Hz):
 *                              tau   = 1 / (2π · fc)
 *                              alpha = 1 / (1 + tau / Te)
 *      (This is the exact discretisation of an RC low-pass filter. Small fc ->
 *       large tau -> small alpha -> more smoothing.)
 *
 *   3. Exponential smoothing:  lowpass(x, x̂_prev, a) = a·x + (1 − a)·x̂_prev
 *
 *   4. Estimate speed: raw derivative, then smooth it with a FIXED cutoff dCutoff:
 *                              dx_i  = (x_i − x̂_{i-1}) / Te
 *                              dx̂_i  = lowpass(dx_i, dx̂_{i-1}, alpha(dCutoff))
 *
 *   5. Adapt the cutoff to speed:
 *                              fc_i = minCutoff + beta · |dx̂_i|
 *
 *   6. Filter the signal:      x̂_i  = lowpass(x_i, x̂_{i-1}, alpha(fc_i))
 *
 * Tuning recipe (from the paper): set beta = 0, lower minCutoff until jitter
 * at rest is acceptable; then raise beta until fast motion stops lagging.
 * ---------------------------------------------------------------------------
 */

export interface OneEuroParams {
  /** Minimum cutoff frequency in Hz (smoothing at rest). */
  minCutoff: number;
  /** Speed coefficient (how fast the cutoff rises with speed). */
  beta: number;
  /** Cutoff frequency for the derivative estimate, Hz. */
  dCutoff: number;
}

/** alpha = 1 / (1 + tau/Te), tau = 1/(2π fc). */
function smoothingFactor(te: number, cutoff: number): number {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / te);
}

export class OneEuroFilter {
  private xPrev: number | null = null; // x̂_{i-1}
  private dxPrev = 0; // dx̂_{i-1}
  private tPrev = 0; // seconds
  /** Last derivative estimate (units/second): handy as a free velocity signal. */
  public derivative = 0;

  constructor(public params: OneEuroParams) {}

  reset(): void {
    this.xPrev = null;
    this.dxPrev = 0;
    this.derivative = 0;
  }

  /**
   * @param x   new raw sample
   * @param tMs timestamp in milliseconds
   * @returns   filtered value x̂_i
   */
  filter(x: number, tMs: number): number {
    const t = tMs / 1000;
    if (this.xPrev === null) {
      // First sample: nothing to smooth against.
      this.xPrev = x;
      this.tPrev = t;
      return x;
    }
    // Guard against duplicate / out-of-order timestamps.
    const te = Math.max(t - this.tPrev, 1e-3);

    // Step 4: smoothed derivative.
    const dx = (x - this.xPrev) / te;
    const aD = smoothingFactor(te, this.params.dCutoff);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;

    // Step 5: speed-adaptive cutoff.
    const cutoff = this.params.minCutoff + this.params.beta * Math.abs(dxHat);

    // Step 6: filter the signal itself.
    const a = smoothingFactor(te, cutoff);
    const xHat = a * x + (1 - a) * this.xPrev;

    this.xPrev = xHat;
    this.dxPrev = dxHat;
    this.tPrev = t;
    this.derivative = dxHat;
    return xHat;
  }
}

/** Convenience: N independent One-Euro filters for a vector (x, y, z...). */
export class OneEuroVectorFilter {
  private filters: OneEuroFilter[];

  constructor(dimensions: number, params: OneEuroParams) {
    this.filters = Array.from({ length: dimensions }, () => new OneEuroFilter(params));
  }

  reset(): void {
    this.filters.forEach((f) => f.reset());
  }

  filter(values: number[], tMs: number): number[] {
    return values.map((v, i) => this.filters[i].filter(v, tMs));
  }
}
