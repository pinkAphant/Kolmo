/** Monotonic generation guard for async UI work that may finish out of order. */
export class LatestOperationGate {
  private generation = 0;

  begin(): number {
    this.generation++;
    return this.generation;
  }

  isCurrent(token: number): boolean {
    return token === this.generation;
  }

  invalidate(): void {
    this.generation++;
  }
}
