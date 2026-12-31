import { describe, expect, it } from "vitest";
import { extractOCRClues } from "./ocr";
import {
  ART_H,
  ART_W,
  buildCardPoseWindows,
  compareFingerprints,
  packNibbleVector,
  quantizeVectorFromRgba,
  unpackNibbleVector,
} from "./vision-math";

function texture(): Uint8Array {
  const rgba = new Uint8Array(ART_W * ART_H * 4);
  for (let y = 0; y < ART_H; y++) {
    for (let x = 0; x < ART_W; x++) {
      const i = (y * ART_W + x) * 4;
      rgba[i] = 35 + ((x * 9 + y * 3) % 170);
      rgba[i + 1] = 40 + ((x * 2 + y * 11) % 160);
      rgba[i + 2] = 45 + ((x * 7 + y * 5) % 150);
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

describe("Motor visual com alterações controladas", () => {
  it("mantém exatamente a assinatura ao compactar o índice", () => {
    const vector = quantizeVectorFromRgba(texture());
    expect(unpackNibbleVector(packNibbleVector(vector), 0)).toEqual(vector);
    expect(compareFingerprints(vector, vector)).toBe(100);
  });

  it("tolera iluminação uniforme sem trocar a estrutura da arte", () => {
    const source = texture();
    const brighter = source.slice();
    for (let i = 0; i < brighter.length; i += 4) {
      for (let c = 0; c < 3; c++) brighter[i + c] = (source[i + c] ?? 0) + 20;
    }
    expect(compareFingerprints(quantizeVectorFromRgba(source), quantizeVectorFromRgba(brighter))).toBeGreaterThanOrEqual(
      95,
    );
  });

  it("prefere a mesma textura com reflexo branco localizado a uma arte incompatível", () => {
    const source = texture();
    const glare = source.slice();
    const unrelated = source.slice();
    for (let y = 20; y < 28; y++) {
      for (let x = 35; x < 46; x++) {
        const i = (y * ART_W + x) * 4;
        glare[i] = glare[i + 1] = glare[i + 2] = 255;
      }
    }
    for (let i = 0; i < unrelated.length; i += 4) {
      for (let c = 0; c < 3; c++) unrelated[i + c] = 255 - (source[i + c] ?? 0);
    }
    const ref = quantizeVectorFromRgba(source);
    expect(compareFingerprints(ref, quantizeVectorFromRgba(glare))).toBeGreaterThan(
      compareFingerprints(ref, quantizeVectorFromRgba(unrelated)) + 30,
    );
  });

  it("mantém os recortes de carta dentro da foto em retrato e paisagem", () => {
    for (const [w, h] of [
      [720, 1000],
      [1920, 1080],
      [1080, 1920],
    ]) {
      const poses = buildCardPoseWindows(w ?? 0, h ?? 0);
      expect(poses.length).toBeGreaterThan(1);
      for (const {
        cardBox: [x, y, cw, ch],
      } of poses) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(cw).toBeGreaterThan(0);
        expect(ch).toBeGreaterThan(0);
        expect(x + cw).toBeLessThanOrEqual(1);
        expect(y + ch).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe("Pistas de leitura da carta física", () => {
  it("identifica nome, número e coleção impressa em português", () => {
    expect(extractOCRClues("BÁSICO Pikachu PV 70\nCRI PT 054/086", "BÁSICO Pikachu PV 70", "CRI PT 054/086")).toEqual({
      name: "Pikachu",
      collectorNumber: "054",
      collectorTotal: "086",
      setCode: "me04",
    });
  });

  it("preserva o número de promoção sem inventar total", () => {
    expect(extractOCRClues("Pikachu\nMEP PT 086", "Pikachu", "MEP PT 086")).toEqual({
      name: "Pikachu",
      collectorNumber: "086",
      collectorTotal: "",
      setCode: "mep",
    });
  });
});
