/**
 * Maps the 1920×1080 stage onto however many pixels the canvas really has
 * (fewer on slow screens), plus a screen-shake offset.
 */
export class View {
  /** Canvas pixels per stage pixel. */
  scale = 1;
  shakeX = 0;
  shakeY = 0;

  /** Draw in stage coordinates, shaken. */
  reset(g: CanvasRenderingContext2D): void {
    g.setTransform(this.scale, 0, 0, this.scale, this.shakeX * this.scale, this.shakeY * this.scale);
  }

  /** Draw in stage coordinates, steady (for the score and other overlays). */
  steady(g: CanvasRenderingContext2D): void {
    g.setTransform(this.scale, 0, 0, this.scale, 0, 0);
  }

  /** Move the origin to (x, y) and rotate, ready to draw a sprite centred there. */
  place(g: CanvasRenderingContext2D, x: number, y: number, rotation: number): void {
    const s = this.scale;
    const cos = Math.cos(rotation) * s;
    const sin = Math.sin(rotation) * s;
    g.setTransform(cos, sin, -sin, cos, (x + this.shakeX) * s, (y + this.shakeY) * s);
  }
}
