type Axis = "L" | "C" | "H";
type GamutState = "srgb" | "p3" | "out";
type Vec3 = [number, number, number];
type Matrix3 = [Vec3, Vec3, Vec3];

interface OklchColor {
  L: number;
  C: number;
  H: number;
}

interface SliderState extends OklchColor {
  hex: string;
  gamut: GamutState;
  lockL: boolean;
  lockC: boolean;
  lockH: boolean;
}

interface SliderSnapPoint {
  pct: number;
  value: number;
}

interface OKLCHApi {
  oklchToHex(L: number, C: number, H: number): string;
  oklchToSrgb(L: number, C: number, H: number): Vec3;
  oklchToLinear(L: number, C: number, H: number): Vec3;
  srgbToOklch(r: number, g: number, b: number): OklchColor;
  hexToOklch(hex: string): OklchColor;
  gamutCheck(L: number, C: number, H: number): GamutState;
  batchOklchToRgb(triples: Vec3[]): Vec3[];
  batchPanelOklchToRgb(triples: Vec3[]): Vec3[];
}

interface PywebviewApi {
  [method: string]: (...args: unknown[]) => Promise<unknown>;
}

interface PywebviewBridge {
  api: PywebviewApi;
}

interface Window {
  OKLCH?: OKLCHApi;
  pywebview?: PywebviewBridge;
  setOKLCH?: (L: number, C: number, H: number) => void;
  onScreenPick?: (hex: string) => void;
  onColorChanged?: (L: number, C: number, H: number) => void;
  redrawCharts?: () => void;
}
