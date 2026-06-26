export type Gesture = "single" | "double" | "hold";

export class GestureRecognizer {
  private holdMs: number;
  private doubleMs: number;
  private onGesture: (g: Gesture) => void;
  private holdTimer?: ReturnType<typeof setTimeout>;
  private singleTimer?: ReturnType<typeof setTimeout>;
  private holdFired = false;

  constructor({
    onGesture,
    holdMs = 500,
    doubleMs = 300,
  }: {
    onGesture: (g: Gesture) => void;
    holdMs?: number;
    doubleMs?: number;
  }) {
    this.onGesture = onGesture;
    this.holdMs = holdMs;
    this.doubleMs = doubleMs;
  }

  down(): void {
    this.holdFired = false;
    this.holdTimer = setTimeout(() => {
      this.holdFired = true;
      this.onGesture("hold");
    }, this.holdMs);
  }

  up(): void {
    clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
    if (this.holdFired) {
      this.holdFired = false;
      return;
    }
    // It's a tap
    if (this.singleTimer !== undefined) {
      // Second tap within doubleMs
      clearTimeout(this.singleTimer);
      this.singleTimer = undefined;
      this.onGesture("double");
    } else {
      this.singleTimer = setTimeout(() => {
        this.singleTimer = undefined;
        this.onGesture("single");
      }, this.doubleMs);
    }
  }

  dispose(): void {
    clearTimeout(this.holdTimer);
    clearTimeout(this.singleTimer);
    this.holdTimer = undefined;
    this.singleTimer = undefined;
    this.holdFired = false;
  }
}
