export const VIEW_WIDTH = 480;
export const VIEW_HEIGHT = 320;

export function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

export function formatTick(value: number): string {
  if (!Number.isFinite(value)) return '';
  if (Math.abs(value) < 1e-9) return '0';
  const magnitude = Math.abs(value);
  if (magnitude >= 100000 || magnitude < 0.001) {
    return value.toExponential(1).replace('e+', 'e');
  }
  const rounded = Number(value.toFixed(2));
  return String(rounded === 0 ? 0 : rounded);
}

function niceStep(rawStep: number): number {
  if (!Number.isFinite(rawStep) || rawStep <= 0) return 1;
  const exponent = Math.floor(Math.log10(rawStep));
  const magnitude = 10 ** exponent;
  const fraction = rawStep / magnitude;
  const niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10;
  const step = niceFraction * magnitude;
  return Number.isFinite(step) && step > 0 ? step : 1;
}

export function niceTicks(min: number, max: number, target: number): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || !(min < max)) return [];
  const step = niceStep((max - min) / Math.max(1, target));
  const start = Math.ceil(min / step) * step;
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(start)) return [];
  const epsilon = step / 1000;
  const ticks: number[] = [];
  for (let index = 0; index < 32; index += 1) {
    const value = start + step * index;
    if (!Number.isFinite(value)) break;
    if (value > max + epsilon) break;
    ticks.push(Math.abs(value) < epsilon ? 0 : Number(value.toFixed(10)));
  }
  return ticks;
}
