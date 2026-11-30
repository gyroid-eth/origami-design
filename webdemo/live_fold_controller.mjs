export class LiveFoldController {
  constructor(io = {}, options = {}) {
    this.io = io;
    this.previewSubsteps = Math.max(1, Math.trunc(Number(options.previewSubsteps ?? 90) || 90));
    this.finishSubsteps = Math.max(1, Math.trunc(Number(options.finishSubsteps ?? this.previewSubsteps) || this.previewSubsteps));
    this.targetTolerance = Math.max(0, Number(options.targetTolerance ?? 0.006) || 0);
    this.minFinishFrames = Math.max(0, Math.trunc(Number(options.minFinishFrames ?? 0) || 0));
    this.maxFinishFrames = Math.max(0, Math.trunc(Number(options.maxFinishFrames ?? 90) || 0));
    this.continuous = options.continuous !== false;
    this.requestPrefix = String(options.requestPrefix ?? "live");
    this.active = false;
    this.releasing = false;
    this.stepInFlight = false;
    this.frameScheduled = false;
    this.finishFrames = 0;
    this.frameCount = 0;
    this.requestSeq = 0;
    this.lastFrame = null;
    this.lastCommit = null;
    this.lastError = null;
  }

  get isActive() {
    return this.active;
  }

  get isStepping() {
    return this.stepInFlight;
  }

  start() {
    this.active = true;
    this.releasing = false;
    this.finishFrames = 0;
    this.lastCommit = null;
    this.lastError = null;
    if (this.continuous) this.schedule();
  }

  targetChanged() {
    if (!this.active) this.start();
    if (!this.continuous) return this.stepOnce({ force: true });
    this.schedule();
    return null;
  }

  release() {
    if (!this.active && !this.lastFrame) return this.commit();
    if (this.releasing) return null;
    this.active = true;
    this.releasing = true;
    this.finishFrames = 0;
    if (!this.continuous) return this.commit();
    if (this.continuous) this.schedule();
    return null;
  }

  cancel(reason = "cancel") {
    this.active = false;
    this.releasing = false;
    this.frameScheduled = false;
    this.lastError = null;
    this.io.onCancel?.(reason);
  }

  schedule() {
    if (!this.active || this.frameScheduled || this.stepInFlight) return;
    const scheduleFrame = this.io.scheduleFrame || ((cb) => setTimeout(() => cb(Date.now()), 16));
    this.frameScheduled = true;
    scheduleFrame((ts) => {
      this.frameScheduled = false;
      return this.stepOnce({ timestamp: ts });
    });
  }

  async stepOnce({ timestamp = null, force = false } = {}) {
    if ((!this.active && !force) || this.stepInFlight) return null;
    this.stepInFlight = true;
    const targetFraction = Number(this.io.getTargetFraction?.());
    const maxSubsteps = this.releasing ? this.finishSubsteps : this.previewSubsteps;
    const requestId = `${this.requestPrefix}-${++this.requestSeq}`;
    try {
      const frame = await this.io.stepByBudget?.({
        requestId,
        targetFraction,
        maxSubsteps,
        timestamp,
        releasing: this.releasing,
        frameCount: this.frameCount,
      });
      if (frame) {
        this.lastFrame = frame;
        this.frameCount += 1;
        this.io.onFrame?.(frame);
      }
      if (this.releasing) {
        this.finishFrames += 1;
        const realized = Number(frame?.realizedFraction ?? frame?.foldProgress);
        const closeEnough = Number.isFinite(realized)
          && Number.isFinite(targetFraction)
          && Math.abs(realized - targetFraction) <= this.targetTolerance;
        const finishFloorMet = this.finishFrames >= this.minFinishFrames;
        if ((closeEnough && finishFloorMet) || this.finishFrames >= this.maxFinishFrames) {
          await this.commit();
          return frame;
        }
      }
      return frame;
    } catch (error) {
      this.lastError = error;
      this.active = false;
      this.releasing = false;
      this.io.onError?.(error);
      return null;
    } finally {
      this.stepInFlight = false;
      if (this.active && this.continuous) this.schedule();
    }
  }

  async commit() {
    if (!this.io.commitFinal) {
      this.active = false;
      this.releasing = false;
      return null;
    }
    const targetFraction = Number(this.io.getTargetFraction?.());
    const result = await this.io.commitFinal({
      requestId: `${this.requestPrefix}-commit-${++this.requestSeq}`,
      targetFraction,
      lastFrame: this.lastFrame,
    });
    this.lastCommit = result;
    this.active = false;
    this.releasing = false;
    this.io.onCommit?.(result);
    return result;
  }
}
