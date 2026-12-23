/**
 * Screenshot pixels <-> global display points. Pure math.
 * Ported from walidboulanouar/freefall src/freefall/act/mapping.py (MIT).
 */
export interface DisplayGeometry {
  displayId: number;
  x: number;
  y: number;
  widthPt: number;
  heightPt: number;
  scale: number;
}
export interface FrameInfo {
  width: number;
  height: number;
  display?: DisplayGeometry | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export class Mapping {
  constructor(
    readonly shotW: number,
    readonly shotH: number,
    readonly originX: number,
    readonly originY: number,
    readonly widthPt: number,
    readonly heightPt: number,
    readonly displayId = 0,
  ) {
    // Zero/negative/non-finite dimensions would yield NaN/Infinity pointer coordinates (division by zero).
    for (const [name, v] of [['shotW', shotW], ['shotH', shotH], ['widthPt', widthPt], ['heightPt', heightPt]] as const) {
      if (!(Number.isFinite(v) && v > 0)) throw new RangeError(`Mapping: ${name} must be a positive finite number`);
    }
    // Origins may be negative (secondary displays) but must be finite, or every mapped point becomes NaN.
    if (!Number.isFinite(originX) || !Number.isFinite(originY)) throw new RangeError('Mapping: origin must be finite');
  }

  static forFrame(frame: FrameInfo): Mapping {
    const d = frame.display ?? { displayId: 0, x: 0, y: 0, widthPt: frame.width, heightPt: frame.height, scale: 1 };
    return new Mapping(frame.width, frame.height, d.x, d.y, d.widthPt, d.heightPt, d.displayId);
  }

  toGlobal(x: number, y: number): [number, number] {
    // Math.min/max propagate NaN, which would otherwise reach the pointer as NaN coordinates.
    if (Number.isNaN(x) || Number.isNaN(y)) throw new RangeError('Mapping.toGlobal: coordinates must not be NaN');
    const cx = Math.min(Math.max(x, 0), this.shotW - 1);
    const cy = Math.min(Math.max(y, 0), this.shotH - 1);
    return [
      round1(this.originX + ((cx + 0.5) * this.widthPt) / this.shotW),
      round1(this.originY + ((cy + 0.5) * this.heightPt) / this.shotH),
    ];
  }

  /** Global point -> screenshot pixel, or null if not on this display. */
  toShot(gx: number, gy: number): [number, number] | null {
    const lx = gx - this.originX;
    const ly = gy - this.originY;
    if (!(lx >= 0 && lx < this.widthPt && ly >= 0 && ly < this.heightPt)) return null;
    // Float rounding can push a point just inside the edge up to shotW; clamp to the last valid pixel.
    return [
      Math.min(Math.trunc((lx * this.shotW) / this.widthPt), this.shotW - 1),
      Math.min(Math.trunc((ly * this.shotH) / this.heightPt), this.shotH - 1),
    ];
  }

  scaleDelta(dx: number, dy: number): [number, number] {
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new RangeError('Mapping.scaleDelta: deltas must be finite');
    return [(dx * this.widthPt) / this.shotW, (dy * this.heightPt) / this.shotH];
  }
}
